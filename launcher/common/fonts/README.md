# Launcher fonts

Static instances the launcher windows draw with (`launcher/common/launcher_ui.c`):

| File | Family name | Source |
| --- | --- | --- |
| `stella-display-600.ttf` | Stella Display | Mona Sans, weight 600 ("Stella" wordmark) |
| `stella-text-400.ttf` … `stella-text-650.ttf` | Stella Text 400 … Stella Text 650 | Manrope, weights 400 / 500 / 600 / 650 |

Both are under the SIL Open Font License 1.1. They are the Latin subsets the
launcher's former HTML page embedded, instanced with fontTools
(`fontTools.varLib.instancer`) at each weight and renamed so every weight is its
own regular face (no STAT table, usWeightClass 400): Pango, Core Text and
DirectWrite then all pick exactly the file asked for. Linux embeds them in the
binary, macOS copies them into `Stella.app/Contents/Resources`, Windows carries
them as RCDATA resources.
