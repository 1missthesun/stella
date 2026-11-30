#define _GNU_SOURCE
/* The engine's `wl_proxy_marshal_flags`, ahead of libwayland's for GDK (see webview_wayland.rs,
 * "Drags and the clipboard"): every request is passed on unchanged, but those that make or
 * destroy objects are first offered to `stella_wl_request`, which may answer one itself.
 * Variadic, so in C; the arguments are read as libwayland reads them. */
#include <dlfcn.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#include <wayland-client-core.h>
#include <wayland-util.h>

#define MAX_ARGS 20

/* Rust: returns nonzero when it answered the request, with the proxy to return in `out`. */
extern int stella_wl_request(struct wl_proxy *proxy, uint32_t opcode, const struct wl_interface *interface,
                             uint32_t flags, struct wl_proxy **out);

typedef struct wl_proxy *(*marshal_array_flags_fn)(struct wl_proxy *, uint32_t, const struct wl_interface *,
                                                   uint32_t, uint32_t, union wl_argument *);

/* `wl_object` leads every `wl_proxy`. */
struct object_head {
	const struct wl_interface *interface;
};

static marshal_array_flags_fn real_marshal(void)
{
	static marshal_array_flags_fn f;
	if (!f)
		f = (marshal_array_flags_fn)dlsym(RTLD_NEXT, "wl_proxy_marshal_array_flags");
	return f;
}

struct wl_proxy *wl_proxy_marshal_flags(struct wl_proxy *proxy, uint32_t opcode, const struct wl_interface *interface,
                                        uint32_t version, uint32_t flags, ...)
{
	if ((flags & WL_MARSHAL_FLAG_DESTROY) || interface) {
		struct wl_proxy *out = NULL;
		if (stella_wl_request(proxy, opcode, interface, flags, &out))
			return out;
	}
	const struct wl_message *message = &((struct object_head *)proxy)->interface->methods[opcode];
	union wl_argument args[MAX_ARGS];
	int count = 0;
	va_list ap;
	va_start(ap, flags);
	for (const char *sig = message->signature; *sig && count < MAX_ARGS; sig++) {
		switch (*sig) {
		case 'i': args[count++].i = va_arg(ap, int32_t); break;
		case 'u': args[count++].u = va_arg(ap, uint32_t); break;
		case 'f': args[count++].f = va_arg(ap, wl_fixed_t); break;
		case 's': args[count++].s = va_arg(ap, const char *); break;
		case 'o': args[count++].o = va_arg(ap, struct wl_object *); break;
		case 'n': args[count++].o = va_arg(ap, struct wl_object *); break;
		case 'a': args[count++].a = va_arg(ap, struct wl_array *); break;
		case 'h': args[count++].h = va_arg(ap, int32_t); break;
		default: break;
		}
	}
	va_end(ap);
	marshal_array_flags_fn f = real_marshal();
	return f ? f(proxy, opcode, interface, version, flags, args) : NULL;
}
