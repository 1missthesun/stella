import { Button, Column, Grid, Image, List, Row, Segmented, Text, stella, useState, type PickedFile } from "@stella/view";

const PRESETS = ["chime", "bell", "success", "complete", "notify", "click", "tick", "pop", "warning", "error", "alarm", "start"] as const;

const sizeOf = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export default function App() {
  const [tab, setTab] = useState("Photos");
  const [photos, setPhotos] = useState<PickedFile[]>([]);
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [note, setNote] = useState("");

  const addPhotos = async () => {
    const picked = await stella.pickFiles({ accept: "images", imageSize: 512 });
    if (picked.length) {
      setPhotos((list) => [...picked, ...list].slice(0, 12));
      stella.sound("pop");
    }
  };

  const openFiles = async () => {
    const picked = await stella.pickFiles();
    if (picked.length) setFiles(picked);
  };

  const exportFirst = async () => {
    const first = files[0];
    if (!first) return;
    const bytes = await first.bytes();
    const where = await stella.saveFile(`copy-of-${first.name}`, bytes);
    setNote(where ? `Saved ${sizeOf(bytes.length)}` : "");
    stella.sound(where ? "success" : "tap");
  };

  return (
    <Column gap={16} padding={20} maxWidth={640}>
      <Text variant="title">Photos, files and sounds</Text>
      <Segmented value={tab} onChange={setTab} options={["Photos", "Files", "Sounds"]} />

      {tab === "Photos" && (
        <Column gap={12}>
          <Row gap={8} align="center">
            <Button variant="primary" icon="image-plus" onPress={addPhotos}>Add photos</Button>
            {photos.length > 0 && <Button variant="ghost" onPress={() => setPhotos([])}>Clear</Button>}
          </Row>
          {photos.length === 0 ? (
            <Text color="muted">No photos yet.</Text>
          ) : (
            <Grid columns={3} gap={8}>
              {photos.map((p, i) => (
                <Column key={`${p.name}-${i}`} gap={4}>
                  <Image src={p.dataUrl ?? ""} aspect={1} radius="md" zoomable />
                  <Text variant="caption" color="muted" lines={1}>{p.width && p.height ? `${p.width} × ${p.height}` : p.name}</Text>
                </Column>
              ))}
            </Grid>
          )}
        </Column>
      )}

      {tab === "Files" && (
        <Column gap={12}>
          <Row gap={8} align="center">
            <Button variant="primary" icon="folder-open" onPress={openFiles}>Open files</Button>
            {files.length > 0 && <Button variant="secondary" icon="arrow-down-to-line" onPress={exportFirst}>Save a copy</Button>}
          </Row>
          {note ? <Text variant="caption" color="muted">{note}</Text> : null}
          <List
            items={files}
            itemKey={(f, i) => `${f.name}-${i}`}
            dividers
            renderItem={(f) => (
              <Column gap={2} padding={[8, 0]}>
                <Row justify="between" gap={8}>
                  <Text weight={500} lines={1}>{f.name}</Text>
                  <Text color="muted">{sizeOf(f.size)}</Text>
                </Row>
                <Text variant="caption" color="muted" lines={1}>
                  {f.text !== undefined ? f.text.split("\n")[0] || "(empty)" : f.width ? `${f.type} · ${f.width} × ${f.height}` : f.type || "file"}
                </Text>
              </Column>
            )}
          />
        </Column>
      )}

      {tab === "Sounds" && (
        <Column gap={12}>
          <Grid columns={3} gap={8}>
            {PRESETS.map((name) => (
              <Button key={name} variant="secondary" onPress={() => stella.sound(name)}>{name}</Button>
            ))}
          </Grid>
          <Row gap={8}>
            <Button variant="ghost" icon="music" onPress={() => stella.sound(["C5", "E5", "G5", { note: "C6", duration: 0.5 }])}>Play a tune</Button>
            <Button variant="ghost" icon="audio-waveform" onPress={() => stella.sound({ frequency: 220, to: 880, duration: 0.6, wave: "triangle" })}>Sweep</Button>
          </Row>
        </Column>
      )}
    </Column>
  );
}
