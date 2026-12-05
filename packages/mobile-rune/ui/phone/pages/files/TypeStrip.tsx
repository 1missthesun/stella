import { GUTTER, Segmented, tapLight } from "../../kit";

// packages/mobile's files/FileTypeStrip: the file types present, as the kit's segmented control in
// a sideways row (it scrolls when there are more than fit).

export type TypeOption<T extends string> = { value: T; label: string };

export function TypeStrip<T extends string>({ id = "phone-files-type", options, value, onChange }: { id?: string; options: readonly TypeOption<T>[]; value: T; onChange: (next: T) => void }) {
  return (
    <row id={`${id}s`} scrollX mx={-GUTTER} px={GUTTER} pt={2} pb={14} shrink={false}>
      <row shrink={false}>
      <Segmented
        id={id}
        label="File type"
        role="tablist"
        size="sm"
        w="fit"
        options={options}
        value={value}
        onChange={(next) => {
          tapLight();
          onChange(next);
        }}
      />
      </row>
      <box w={GUTTER} shrink={false} />
    </row>
  );
}
