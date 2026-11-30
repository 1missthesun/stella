// The empty-state motifs' layers as the engine draws them. Edit here.

export type MotifLayer = { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly rotate: number; readonly delay: number; readonly motion: string; readonly orbit: boolean; readonly vw: number; readonly vh: number; readonly body: string };

export const MOTIFS = {
  files: {
    back: [
      {"x":13.514,"y":18.243,"w":31.081,"h":39.189,"rotate":-15,"delay":0,"motion":"es-float","orbit":false,"vw":46,"vh":58,"body":"<defs><linearGradient id=\"R1\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><rect x=\"0.75\" y=\"0.75\" width=\"44.5\" height=\"56.5\" rx=\"9\" class=\"es-card\"></rect><rect x=\"7\" y=\"8\" width=\"19\" height=\"4\" rx=\"2\" fill=\"url(#R1)\" opacity=\"0.85\"></rect><rect x=\"7\" y=\"18\" width=\"32\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect><rect x=\"7\" y=\"25\" width=\"28\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect><rect x=\"7\" y=\"32\" width=\"31\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect><rect x=\"7\" y=\"39\" width=\"17\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect>"},
      {"x":55.405,"y":18.243,"w":31.081,"h":39.189,"rotate":15,"delay":-2.4,"motion":"es-float","orbit":false,"vw":46,"vh":58,"body":"<defs><linearGradient id=\"R2\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><rect x=\"0.75\" y=\"0.75\" width=\"44.5\" height=\"56.5\" rx=\"9\" class=\"es-card\"></rect><circle cx=\"23\" cy=\"22\" r=\"10.5\" fill=\"url(#R2)\" opacity=\"0.9\"></circle><path d=\"M20.2 17.6 L27.4 22 L20.2 26.4 Z\" fill=\"#ffffff\"></path><rect x=\"7\" y=\"40\" width=\"32\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect><rect x=\"11\" y=\"47\" width=\"24\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect>"},
      {"x":34.459,"y":11.486,"w":31.081,"h":39.189,"rotate":0,"delay":-4.8,"motion":"es-float","orbit":false,"vw":46,"vh":58,"body":"<defs><linearGradient id=\"R3\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><rect x=\"0.75\" y=\"0.75\" width=\"44.5\" height=\"56.5\" rx=\"9\" class=\"es-card\"></rect><rect x=\"6\" y=\"6\" width=\"34\" height=\"24\" rx=\"5\" fill=\"url(#R3)\" opacity=\"0.9\"></rect><circle cx=\"32\" cy=\"13\" r=\"2.6\" fill=\"#ffffff\" opacity=\"0.85\"></circle><path d=\"M6 27 L17 17.5 L25 24.5 L30 20.5 L40 28.5 L40 30 L6 30 Z\" fill=\"#ffffff\" opacity=\"0.35\"></path><rect x=\"6\" y=\"37\" width=\"27\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect><rect x=\"6\" y=\"44\" width=\"19\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect>"},
    ],
    front: [
    ],
  },
  search: {
    back: [
      {"x":24.324,"y":18.243,"w":43.243,"h":9.459,"rotate":0,"delay":0,"motion":"es-float es-float--row","orbit":false,"vw":64,"vh":14,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"62.5\" height=\"12.5\" rx=\"6.25\" class=\"es-card\"></rect><circle cx=\"7.5\" cy=\"7\" r=\"2.6\" class=\"es-line\"></circle><rect x=\"14\" y=\"5.5\" width=\"40\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect>"},
      {"x":28.378,"y":72.297,"w":35.135,"h":9.459,"rotate":0,"delay":-3,"motion":"es-float es-float--row","orbit":false,"vw":52,"vh":14,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"50.5\" height=\"12.5\" rx=\"6.25\" class=\"es-card\"></rect><circle cx=\"7.5\" cy=\"7\" r=\"2.6\" class=\"es-line\"></circle><rect x=\"14\" y=\"5.5\" width=\"28\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect>"},
      {"x":21.622,"y":20.27,"w":64.865,"h":64.865,"rotate":0,"delay":0,"motion":"es-sweep","orbit":false,"vw":96,"vh":96,"body":"<defs><linearGradient id=\"R0\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><path d=\"M69 69 L86 86\" stroke=\"url(#R0)\" stroke-width=\"8\" stroke-linecap=\"round\"></path><circle cx=\"44\" cy=\"44\" r=\"33\" class=\"es-lens\"></circle><path d=\"M20.5 34 A 25.5 25.5 0 0 1 34.5 20.3\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\"0.5\" stroke-width=\"2.5\" stroke-linecap=\"round\"></path>"},
    ],
    front: [
    ],
  },
  unavailable: {
    back: [
      {"x":21.622,"y":18.243,"w":37.838,"h":47.297,"rotate":-7,"delay":0,"motion":"es-float","orbit":false,"vw":56,"vh":70,"body":"<defs><linearGradient id=\"R3\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><rect x=\"0.75\" y=\"0.75\" width=\"54.5\" height=\"68.5\" rx=\"9\" class=\"es-card es-card--ghost\"></rect><rect x=\"8\" y=\"10\" width=\"19\" height=\"4\" rx=\"2\" class=\"es-line es-line--soft\"></rect><rect x=\"8\" y=\"20\" width=\"40\" height=\"3\" rx=\"1.5\" class=\"es-line es-line--soft\"></rect><rect x=\"8\" y=\"27\" width=\"34\" height=\"3\" rx=\"1.5\" class=\"es-line es-line--soft\"></rect><rect x=\"8\" y=\"34\" width=\"37\" height=\"3\" rx=\"1.5\" class=\"es-line es-line--soft\"></rect>"},
    ],
    front: [
    ],
  },
  preview: {
    back: [
      {"x":21.622,"y":18.243,"w":37.838,"h":47.297,"rotate":-7,"delay":0,"motion":"es-float","orbit":false,"vw":56,"vh":70,"body":"<defs><linearGradient id=\"R3\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><rect x=\"0.75\" y=\"0.75\" width=\"54.5\" height=\"68.5\" rx=\"9\" class=\"es-card\"></rect><rect x=\"7\" y=\"8\" width=\"19\" height=\"4\" rx=\"2\" fill=\"url(#R3)\" opacity=\"0.85\"></rect><rect x=\"7\" y=\"18\" width=\"42\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect><rect x=\"7\" y=\"25\" width=\"38\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect><rect x=\"7\" y=\"32\" width=\"41\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect><rect x=\"7\" y=\"39\" width=\"17\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect>"},
      {"x":50.676,"y":11.486,"w":17.568,"h":17.568,"rotate":0,"delay":-1.6,"motion":"es-float es-float--badge","orbit":false,"vw":26,"vh":26,"body":"<defs><linearGradient id=\"R0\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><circle cx=\"13\" cy=\"13\" r=\"12.25\" class=\"es-card\"></circle><path d=\"M18.4 13a5.4 5.4 0 1 1-1.6-3.8\" fill=\"none\" stroke=\"url(#R0)\" stroke-width=\"2\" stroke-linecap=\"round\"></path><path d=\"M17.6 6.6v3.2h-3.2\" fill=\"none\" stroke=\"url(#R0)\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path>"},
    ],
    front: [
    ],
  },
  blank: {
    back: [
      {"x":21.622,"y":18.243,"w":37.838,"h":47.297,"rotate":-7,"delay":0,"motion":"es-float","orbit":false,"vw":56,"vh":70,"body":"<defs><linearGradient id=\"R3\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><rect x=\"0.75\" y=\"0.75\" width=\"54.5\" height=\"68.5\" rx=\"9\" class=\"es-card\"></rect><rect x=\"8\" y=\"9\" width=\"16\" height=\"4\" rx=\"2\" class=\"es-line es-line--soft\"></rect>"},
    ],
    front: [
    ],
  },
  changes: {
    back: [
      {"x":21.622,"y":18.243,"w":37.838,"h":47.297,"rotate":-7,"delay":0,"motion":"es-float","orbit":false,"vw":56,"vh":70,"body":"<defs><linearGradient id=\"R3\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><rect x=\"0.75\" y=\"0.75\" width=\"54.5\" height=\"68.5\" rx=\"9\" class=\"es-card\"></rect><rect x=\"7\" y=\"8\" width=\"18\" height=\"4\" rx=\"2\" class=\"es-line\"></rect><g><rect x=\"5\" y=\"16.5\" width=\"46\" height=\"6\" rx=\"2\" fill=\"#00aad8\" opacity=\"0.12\"></rect><rect x=\"8\" y=\"18\" width=\"3\" height=\"3\" rx=\"1\" fill=\"#00aad8\" opacity=\"0.85\"></rect><rect x=\"14\" y=\"18\" width=\"32\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect></g><g><rect x=\"5\" y=\"24.5\" width=\"46\" height=\"6\" rx=\"2\" fill=\"#be57a4\" opacity=\"0.12\"></rect><rect x=\"8\" y=\"26\" width=\"3\" height=\"3\" rx=\"1\" fill=\"#be57a4\" opacity=\"0.85\"></rect><rect x=\"14\" y=\"26\" width=\"26\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect></g><g><rect x=\"5\" y=\"32.5\" width=\"46\" height=\"6\" rx=\"2\" fill=\"#00aad8\" opacity=\"0.12\"></rect><rect x=\"8\" y=\"34\" width=\"3\" height=\"3\" rx=\"1\" fill=\"#00aad8\" opacity=\"0.85\"></rect><rect x=\"14\" y=\"34\" width=\"32\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect></g><g><rect x=\"5\" y=\"40.5\" width=\"46\" height=\"6\" rx=\"2\" fill=\"#be57a4\" opacity=\"0.12\"></rect><rect x=\"8\" y=\"42\" width=\"3\" height=\"3\" rx=\"1\" fill=\"#be57a4\" opacity=\"0.85\"></rect><rect x=\"14\" y=\"42\" width=\"26\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect></g>"},
    ],
    front: [
    ],
  },
  apps: {
    back: [
      {"x":41.216,"y":3.378,"w":17.568,"h":17.568,"rotate":0,"delay":0,"motion":"es-tile","orbit":true,"vw":26,"vh":26,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"24.5\" height=\"24.5\" rx=\"7.5\" class=\"es-card\"></rect><circle cx=\"13\" cy=\"13\" r=\"5\" fill=\"#00aad8\"></circle>"},
      {"x":73.985,"y":22.297,"w":17.568,"h":17.568,"rotate":0,"delay":0,"motion":"es-tile","orbit":true,"vw":26,"vh":26,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"24.5\" height=\"24.5\" rx=\"7.5\" class=\"es-card\"></rect><rect x=\"8.5\" y=\"8.5\" width=\"9\" height=\"9\" rx=\"2.5\" fill=\"#3493d9\"></rect>"},
      {"x":73.985,"y":60.135,"w":17.568,"h":17.568,"rotate":0,"delay":0,"motion":"es-tile","orbit":true,"vw":26,"vh":26,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"24.5\" height=\"24.5\" rx=\"7.5\" class=\"es-card\"></rect><path d=\"M13 7.6 L18.4 17.2 L7.6 17.2 Z\" fill=\"#4878db\"></path>"},
      {"x":41.216,"y":79.054,"w":17.568,"h":17.568,"rotate":0,"delay":0,"motion":"es-tile","orbit":true,"vw":26,"vh":26,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"24.5\" height=\"24.5\" rx=\"7.5\" class=\"es-card\"></rect><circle cx=\"13\" cy=\"13\" r=\"5\" fill=\"#7449c5\"></circle>"},
      {"x":8.448,"y":60.135,"w":17.568,"h":17.568,"rotate":0,"delay":0,"motion":"es-tile","orbit":true,"vw":26,"vh":26,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"24.5\" height=\"24.5\" rx=\"7.5\" class=\"es-card\"></rect><rect x=\"8.5\" y=\"8.5\" width=\"9\" height=\"9\" rx=\"2.5\" fill=\"#be57a4\"></rect>"},
      {"x":8.448,"y":22.297,"w":17.568,"h":17.568,"rotate":0,"delay":0,"motion":"es-tile","orbit":true,"vw":26,"vh":26,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"24.5\" height=\"24.5\" rx=\"7.5\" class=\"es-card\"></rect><path d=\"M13 7.6 L18.4 17.2 L7.6 17.2 Z\" fill=\"#00aad8\"></path>"},
    ],
    front: [
    ],
  },
  trash: {
    back: [
      {"x":14.865,"y":45.27,"w":70.27,"h":20.27,"rotate":0,"delay":0,"motion":"","orbit":false,"vw":104,"vh":30,"body":"<path d=\"M10 14 Q 52 2 94 14 L 100 28 L 4 28 Z\" class=\"es-card es-card--inset\"></path>"},
    ],
    front: [
      {"x":14.865,"y":59.459,"w":70.27,"h":32.432,"rotate":0,"delay":0,"motion":"","orbit":false,"vw":104,"vh":48,"body":"<defs><linearGradient id=\"R0\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><path d=\"M4 4 L 100 4 L 92 40 Q 91 46 84 46 L 20 46 Q 13 46 12 40 Z\" class=\"es-card\"></path><rect x=\"2\" y=\"1\" width=\"100\" height=\"7\" rx=\"3.5\" class=\"es-card es-card--rim\"></rect><rect x=\"38\" y=\"22\" width=\"28\" height=\"4\" rx=\"2\" fill=\"url(#R0)\" opacity=\"0.75\"></rect>"},
    ],
  },
  updates: {
    back: [
      {"x":9.459,"y":9.459,"w":81.081,"h":81.081,"rotate":0,"delay":0,"motion":"","orbit":false,"vw":120,"vh":120,"body":"<circle cx=\"60\" cy=\"60\" r=\"56\" fill=\"none\" class=\"es-ring\"></circle><circle cx=\"60\" cy=\"13\" r=\"1.8\" class=\"es-tick es-tick--major\"></circle><circle cx=\"83.5\" cy=\"19.296806022131378\" r=\"1.1\" class=\"es-tick\"></circle><circle cx=\"100.70319397786861\" cy=\"36.5\" r=\"1.1\" class=\"es-tick\"></circle><circle cx=\"107\" cy=\"60\" r=\"1.8\" class=\"es-tick es-tick--major\"></circle><circle cx=\"100.70319397786862\" cy=\"83.49999999999999\" r=\"1.1\" class=\"es-tick\"></circle><circle cx=\"83.5\" cy=\"100.70319397786862\" r=\"1.1\" class=\"es-tick\"></circle><circle cx=\"60.00000000000001\" cy=\"107\" r=\"1.8\" class=\"es-tick es-tick--major\"></circle><circle cx=\"36.5\" cy=\"100.70319397786861\" r=\"1.1\" class=\"es-tick\"></circle><circle cx=\"19.2968060221314\" cy=\"83.50000000000003\" r=\"1.1\" class=\"es-tick\"></circle><circle cx=\"13\" cy=\"60.00000000000001\" r=\"1.8\" class=\"es-tick es-tick--major\"></circle><circle cx=\"19.296806022131385\" cy=\"36.5\" r=\"1.1\" class=\"es-tick\"></circle><circle cx=\"36.49999999999998\" cy=\"19.2968060221314\" r=\"1.1\" class=\"es-tick\"></circle>"},
      {"x":9.459,"y":9.459,"w":81.081,"h":81.081,"rotate":0,"delay":0,"motion":"es-spin","orbit":false,"vw":120,"vh":120,"body":"<defs><linearGradient id=\"R0-arc\" x1=\"0\" y1=\"1\" x2=\"0\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><path d=\"M 7.0071950895047905 78.1042157443562 A 56 56 0 0 1 60 4\" fill=\"none\" stroke=\"url(#R0-arc)\" stroke-width=\"2.5\" stroke-linecap=\"round\" opacity=\"0.9\"></path><circle cx=\"60\" cy=\"4\" r=\"4\" fill=\"#be57a4\"></circle><circle cx=\"60\" cy=\"4\" r=\"1.6\" fill=\"#ffffff\" opacity=\"0.9\"></circle>"},
      {"x":68.243,"y":14.189,"w":17.568,"h":17.568,"rotate":0,"delay":0,"motion":"es-float es-float--badge","orbit":false,"vw":26,"vh":26,"body":"<defs><linearGradient id=\"R0\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><circle cx=\"13\" cy=\"13\" r=\"12\" fill=\"url(#R0)\"></circle><path d=\"M8.2 13.4 11.4 16.4 17.8 9.8\" fill=\"none\" stroke=\"#ffffff\" stroke-width=\"2.2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path>"},
    ],
    front: [
    ],
  },
  mail: {
    back: [
      {"x":10.135,"y":2.027,"w":39.189,"h":9.459,"rotate":0,"delay":-1.2,"motion":"es-float es-float--row","orbit":false,"vw":58,"vh":14,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"56.5\" height=\"12.5\" rx=\"6.25\" class=\"es-card\"></rect><circle cx=\"7.5\" cy=\"7\" r=\"2.6\" fill=\"#3493d9\"></circle><rect x=\"14\" y=\"5.5\" width=\"34\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect>"},
      {"x":64.189,"y":68.243,"w":31.081,"h":9.459,"rotate":0,"delay":-3.6,"motion":"es-float es-float--row","orbit":false,"vw":46,"vh":14,"body":"<rect x=\"0.75\" y=\"0.75\" width=\"44.5\" height=\"12.5\" rx=\"6.25\" class=\"es-card\"></rect><circle cx=\"7.5\" cy=\"7\" r=\"2.6\" fill=\"#be57a4\"></circle><rect x=\"14\" y=\"5.5\" width=\"22\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect>"},
      {"x":21.622,"y":14.189,"w":56.757,"h":39.189,"rotate":-4,"delay":0,"motion":"es-float","orbit":false,"vw":84,"vh":58,"body":"<defs><linearGradient id=\"R0\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#00aad8\"></stop><stop offset=\"0.5\" stop-color=\"#4878db\"></stop><stop offset=\"1\" stop-color=\"#be57a4\"></stop></linearGradient></defs><rect x=\"0.75\" y=\"0.75\" width=\"82.5\" height=\"56.5\" rx=\"10\" class=\"es-card\"></rect><path d=\"M8 10 L42 31 L76 10\" fill=\"none\" stroke=\"url(#R0)\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><rect x=\"12\" y=\"42\" width=\"26\" height=\"3\" rx=\"1.5\" class=\"es-line\"></rect>"},
    ],
    front: [
    ],
  },
} as const satisfies Record<string, { back: readonly MotifLayer[]; front: readonly MotifLayer[] }>;
