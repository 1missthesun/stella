package main

// `stella-saves-fs restore` brings a workspace's large files back without making the task wait for them.
//
// The restore script extracts the small files first, then runs this as root with the list of large files the export
// left out. It creates every listed file at its exact size, mode and time, asks the kernel (fanotify permission
// events) to hold any open of them, and only then reports ready, so the task starts at once. The files download in the
// background, 16 ranges at a time; one a process opens jumps the queue, and its open is let through the moment that
// file is whole. A process that never opens them never waits.
//
// Where fanotify isn't available it downloads everything before reporting ready, as restores always did.

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
)

type deferredFile struct {
	Path   string `json:"path"`
	Sha256 string `json:"sha256"`
	Size   int64  `json:"size"`
	Mode   uint32 `json:"mode"`
	Mtime  int64  `json:"mtime"`

	fd      int
	next    int64 // the first byte no worker has taken yet
	left    int   // ranges still to land
	done    bool
	failed  bool
	settled bool    // its outcome is final: whole, or failed
	waiters []int32 // event fds of opens held until the file is whole
}

const (
	rangeBytes = 16 << 20
	workers    = 16
	attempts   = 8
)

type restorer struct {
	mu       sync.Mutex
	files    []*deferredFile
	byInode  map[[2]uint64]*deferredFile
	urgent   []*deferredFile
	cursor   int
	pending  int
	allDone  chan struct{}
	fan      int
	base     string
	auth     string
	client   *http.Client
	started  time.Time
	failures int
}

func logf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "%s stella-restore: %s\n", time.Now().UTC().Format("15:04:05.000"), fmt.Sprintf(format, args...))
}

func setTimes(fd int, mtimeMs int64) error {
	tv := unix.NsecToTimeval(mtimeMs * int64(time.Millisecond))
	return unix.Futimes(fd, []unix.Timeval{tv, tv})
}

// openParent walks to a file's folder one component at a time without following links, so nothing in the
// workspace can point a write outside it. A missing folder is made (the archive normally made it already).
func openParent(root int, rel string, uid, gid int) (int, string, error) {
	parts := strings.Split(rel, "/")
	for _, part := range parts {
		if part == "" || part == "." || part == ".." {
			return -1, "", fmt.Errorf("bad path %q", rel)
		}
	}
	dir, err := unix.Dup(root)
	if err != nil {
		return -1, "", err
	}
	for _, part := range parts[:len(parts)-1] {
		next, err := unix.Openat(dir, part, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
		if errors.Is(err, unix.ENOENT) {
			if err = unix.Mkdirat(dir, part, 0o755); err == nil || errors.Is(err, unix.EEXIST) {
				_ = unix.Fchownat(dir, part, uid, gid, unix.AT_SYMLINK_NOFOLLOW)
				next, err = unix.Openat(dir, part, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
			}
		}
		unix.Close(dir)
		if err != nil {
			return -1, "", fmt.Errorf("%s: %w", rel, err)
		}
		dir = next
	}
	return dir, parts[len(parts)-1], nil
}

type parentTimes struct {
	fd           int
	atime, mtime unix.Timespec
}

// prepare creates every file at its final size, owner, mode and time, and holds opens of it when gate is set.
func (r *restorer) prepare(root string, uid, gid int, gate bool) error {
	rootFd, err := unix.Open(root, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(rootFd)
	parents := map[[2]uint64]parentTimes{}
	defer func() {
		// Creating the files touched their folders' times: put back what the archive set.
		for _, parent := range parents {
			_ = unix.UtimesNanoAt(parent.fd, "", []unix.Timespec{parent.atime, parent.mtime}, unix.AT_EMPTY_PATH)
			unix.Close(parent.fd)
		}
	}()
	for _, file := range r.files {
		dir, name, err := openParent(rootFd, file.Path, uid, gid)
		if err != nil {
			return err
		}
		var dirStat unix.Stat_t
		if err := unix.Fstat(dir, &dirStat); err != nil {
			unix.Close(dir)
			return err
		}
		key := [2]uint64{dirStat.Dev, dirStat.Ino}
		if _, seen := parents[key]; seen {
			unix.Close(dir)
			dir = parents[key].fd
		} else {
			parents[key] = parentTimes{fd: dir, atime: dirStat.Atim, mtime: dirStat.Mtim}
		}
		fd, err := unix.Openat(dir, name, unix.O_RDWR|unix.O_CREAT|unix.O_TRUNC|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
		if err != nil {
			return fmt.Errorf("%s: %w", file.Path, err)
		}
		file.fd = fd
		if err := unix.Fchown(fd, uid, gid); err != nil {
			return err
		}
		if err := unix.Ftruncate(fd, file.Size); err != nil {
			return err
		}
		if err := unix.Fchmod(fd, file.Mode&0o7777); err != nil {
			return err
		}
		if err := setTimes(fd, file.Mtime); err != nil {
			return err
		}
		var st unix.Stat_t
		if err := unix.Fstat(fd, &st); err != nil {
			return err
		}
		r.byInode[[2]uint64{st.Dev, st.Ino}] = file
		file.left = int((file.Size + rangeBytes - 1) / rangeBytes)
		if file.left == 0 {
			file.done = true
			unix.Close(fd)
			continue
		}
		r.pending++
		if gate {
			// The file's own descriptor was opened before the mark, so this process's writes are never held.
			if err := unix.FanotifyMark(r.fan, unix.FAN_MARK_ADD, unix.FAN_OPEN_PERM|unix.FAN_OPEN_EXEC_PERM, fd, ""); err != nil {
				return fmt.Errorf("mark %s: %w", file.Path, err)
			}
		}
	}
	return nil
}

func (r *restorer) respond(eventFd int32, allow bool) {
	response := unix.FanotifyResponse{Fd: eventFd, Response: unix.FAN_ALLOW}
	if !allow {
		response.Response = unix.FAN_DENY
	}
	buf := (*[unsafe.Sizeof(response)]byte)(unsafe.Pointer(&response))[:]
	if _, err := unix.Write(r.fan, buf); err != nil {
		logf("respond: %v", err)
	}
	unix.Close(int(eventFd))
}

// watch answers the kernel's held opens: at once for a whole file, else when it lands (and it goes first).
func (r *restorer) watch() {
	buf := make([]byte, 64<<10)
	size := int(unsafe.Sizeof(unix.FanotifyEventMetadata{}))
	for {
		n, err := unix.Read(r.fan, buf)
		if errors.Is(err, unix.EINTR) || errors.Is(err, unix.EAGAIN) {
			continue
		}
		if err != nil {
			logf("fanotify read: %v", err)
			return
		}
		for offset := 0; offset+size <= n; {
			event := (*unix.FanotifyEventMetadata)(unsafe.Pointer(&buf[offset]))
			if event.Event_len < uint32(size) {
				break
			}
			offset += int(event.Event_len)
			if event.Fd < 0 {
				continue
			}
			var st unix.Stat_t
			if err := unix.Fstat(int(event.Fd), &st); err != nil {
				r.respond(event.Fd, true)
				continue
			}
			r.mu.Lock()
			file := r.byInode[[2]uint64{st.Dev, st.Ino}]
			switch {
			case file == nil || file.done:
				r.mu.Unlock()
				r.respond(event.Fd, true)
			case file.failed:
				r.mu.Unlock()
				r.respond(event.Fd, false)
			default:
				if len(file.waiters) == 0 {
					logf("held open of %s (pid %d); fetching it first", file.Path, event.Pid)
					r.urgent = append(r.urgent, file)
				}
				file.waiters = append(file.waiters, event.Fd)
				r.mu.Unlock()
			}
		}
	}
}

type job struct {
	file     *deferredFile
	from, to int64 // inclusive
}

// take hands a worker the next range: files someone is waiting on first, then the list in order.
func (r *restorer) take() (job, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for len(r.urgent) > 0 {
		file := r.urgent[0]
		if file.next < file.Size && !file.failed {
			return r.claim(file), true
		}
		r.urgent = r.urgent[1:]
	}
	for r.cursor < len(r.files) {
		file := r.files[r.cursor]
		if file.next < file.Size && !file.failed {
			return r.claim(file), true
		}
		r.cursor++
	}
	return job{}, false
}

func (r *restorer) claim(file *deferredFile) job {
	from := file.next
	to := min(file.Size, from+rangeBytes) - 1
	file.next = to + 1
	return job{file: file, from: from, to: to}
}

func (r *restorer) fetch(j job) error {
	var last error
	for attempt := 1; attempt <= attempts; attempt++ {
		if attempt > 1 {
			time.Sleep(time.Duration(attempt*attempt) * 250 * time.Millisecond)
		}
		if last = r.fetchOnce(j); last == nil {
			return nil
		}
	}
	return last
}

func (r *restorer) fetchOnce(j job) error {
	request, err := http.NewRequest(http.MethodGet, r.base+"/"+j.file.Sha256, nil)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+r.auth)
	request.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", j.from, j.to))
	response, err := r.client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	want := fmt.Sprintf("bytes %d-%d/%d", j.from, j.to, j.file.Size)
	if response.StatusCode != http.StatusPartialContent || response.Header.Get("Content-Range") != want {
		return fmt.Errorf("HTTP %d %q, wanted %q", response.StatusCode, response.Header.Get("Content-Range"), want)
	}
	buf := make([]byte, 1<<20)
	position := j.from
	for {
		n, readErr := response.Body.Read(buf)
		if n > 0 {
			if position+int64(n) > j.to+1 {
				return fmt.Errorf("range overran %s", want)
			}
			for written := 0; written < n; {
				w, err := unix.Pwrite(j.file.fd, buf[written:n], position+int64(written))
				if err != nil {
					return err
				}
				written += w
			}
			position += int64(n)
			// A write moves the file's time; put it back at once, so a save scan sees the file unchanged and never
			// opens (and waits on) a file that is still arriving.
			_ = setTimes(j.file.fd, j.file.Mtime)
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return readErr
		}
	}
	if position != j.to+1 {
		return fmt.Errorf("short range %d/%d", position, j.to+1)
	}
	return nil
}

func (r *restorer) landed(file *deferredFile, err error, gate bool) {
	r.mu.Lock()
	if err != nil {
		if !file.failed {
			file.failed = true
			r.failures++
			logf("could not fetch %s: %v", file.Path, err)
		}
	} else {
		file.left--
	}
	if file.settled || (!file.failed && file.left > 0) {
		r.mu.Unlock()
		return
	}
	file.settled = true
	waiters := file.waiters
	file.waiters = nil
	if !file.failed {
		_ = setTimes(file.fd, file.Mtime)
		file.done = true
	}
	r.pending--
	if r.pending == 0 {
		close(r.allDone)
	}
	r.mu.Unlock()
	if gate && !file.failed {
		// No later open is held; a failed file stays held, so nothing ever reads it part-written.
		if err := unix.FanotifyMark(r.fan, unix.FAN_MARK_REMOVE, unix.FAN_OPEN_PERM|unix.FAN_OPEN_EXEC_PERM, file.fd, ""); err != nil {
			logf("unmark %s: %v", file.Path, err)
		}
	}
	for _, waiter := range waiters {
		r.respond(waiter, !file.failed)
	}
	if !file.failed {
		unix.Close(file.fd)
	}
}

func (r *restorer) download(gate bool) {
	var wg sync.WaitGroup
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				j, ok := r.take()
				if !ok {
					return
				}
				r.landed(j.file, r.fetch(j), gate)
			}
		}()
	}
	wg.Wait()
}

func runRestore(args []string) {
	flags := flag.NewFlagSet("restore", flag.ExitOnError)
	root := flags.String("root", "/workspace/world", "the workspace the files belong in")
	list := flags.String("list", "", "the export's list of large files")
	base := flags.String("base", "", "the blob route, without the sha")
	ready := flags.String("ready", "", "created once every file is in place and held")
	uid := flags.Int("uid", 42424, "owner of the files")
	gid := flags.Int("gid", 42424, "group of the files")
	probe := flags.Bool("probe", false, "exit 0: this binary can restore")
	_ = flags.Parse(args)
	if *probe {
		return
	}
	auth := os.Getenv("STELLA_WORLD_AUTH")
	os.Unsetenv("STELLA_WORLD_AUTH")
	if *list == "" || *base == "" || *ready == "" || auth == "" {
		logf("restore needs --list, --base, --ready and STELLA_WORLD_AUTH")
		os.Exit(2)
	}
	text, err := os.ReadFile(*list)
	if err != nil {
		logf("%v", err)
		os.Exit(1)
	}
	r := &restorer{
		byInode: map[[2]uint64]*deferredFile{},
		allDone: make(chan struct{}),
		base:    *base,
		auth:    auth,
		started: time.Now(),
		client: &http.Client{
			Timeout: 3 * time.Minute,
			// One connection per worker: ranges over a single HTTP/2 connection share its window.
			Transport: &http.Transport{
				Proxy:               http.ProxyFromEnvironment,
				MaxIdleConnsPerHost: workers,
				MaxConnsPerHost:     workers,
				ForceAttemptHTTP2:   false,
				TLSNextProto:        map[string]func(string, *tls.Conn) http.RoundTripper{},
			},
		},
	}
	if err := json.Unmarshal(text, &r.files); err != nil {
		logf("list: %v", err)
		os.Exit(1)
	}
	var limit unix.Rlimit
	if unix.Getrlimit(unix.RLIMIT_NOFILE, &limit) == nil && limit.Cur < limit.Max {
		limit.Cur = limit.Max
		_ = unix.Setrlimit(unix.RLIMIT_NOFILE, &limit)
	}
	fan, fanErr := unix.FanotifyInit(
		unix.FAN_CLASS_CONTENT|unix.FAN_CLOEXEC|unix.FAN_UNLIMITED_QUEUE|unix.FAN_UNLIMITED_MARKS,
		unix.O_RDONLY|unix.O_LARGEFILE|unix.O_CLOEXEC,
	)
	gate := fanErr == nil
	r.fan = fan
	if !gate {
		logf("fanotify unavailable (%v): fetching everything before ready", fanErr)
	}
	if err := r.prepare(*root, *uid, *gid, gate); err != nil {
		logf("prepare: %v", err)
		os.Exit(1)
	}
	var bytes int64
	for _, file := range r.files {
		bytes += file.Size
	}
	if gate {
		go r.watch()
		// The task's own work comes first: the download takes what CPU is left.
		_ = unix.Setpriority(unix.PRIO_PROCESS, 0, 10)
		if r.pending == 0 {
			close(r.allDone)
		}
	}
	signalReady := func() {
		if err := os.WriteFile(*ready, []byte(fmt.Sprintf("files=%d bytes=%d gated=%t prepareMs=%d\n", len(r.files), bytes, gate, time.Since(r.started).Milliseconds())), 0o644); err != nil {
			logf("ready: %v", err)
			os.Exit(1)
		}
	}
	if gate {
		signalReady()
	}
	if r.pending > 0 {
		r.download(gate)
		<-r.allDone
	}
	elapsed := time.Since(r.started)
	logf("files=%d bytes=%d ms=%d MBps=%.1f failed=%d gated=%t", len(r.files), bytes, elapsed.Milliseconds(), float64(bytes)/elapsed.Seconds()/1e6, r.failures, gate)
	if !gate {
		if r.failures > 0 {
			os.Exit(1)
		}
		signalReady()
		return
	}
	if r.failures > 0 {
		// The failed files stay held (every open is refused) for as long as the container lives, so neither the
		// task nor its save ever reads one part-written.
		select {}
	}
}
