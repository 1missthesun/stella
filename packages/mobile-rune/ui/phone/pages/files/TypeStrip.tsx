import { GUTTER, tapLight, WordPicker } from "../../kit";

// packages/mobile's files/FileTypeStrip: the file types present, as the kit's word picker in a
// sideways row (it scrolls when there are more than fit).

export type TypeOption<T extends string> = { value: T; label: string };

export function TypeStrip<T extends string>({ id = "phone-files-type", options, value, onChange }: { id?: string; options: readonly TypeOption<T>[]; value: T; onChange: (next: T) => void }) {
  return (
    <row id={`${id}s`} scrollX mx={-GUTTER} px={GUTTER} pb={6} shrink={false}>
      <WordPicker
        id={id}
        label="File type"
        role="tablist"
        options={options}
        value={value}
        onChange={(next) => {
          tapLight();
          onChange(next);
        }}
      />
      <box w={GUTTER} shrink={false} />
    </row>
  );
}
