import { useGT } from "gt-react";
import { CheckIcon, MinusIcon } from "lucide-react";

import { ScrollArea } from "../../ui/scroll-area";

export interface OpenBotComparisonTableCardData {
  readonly kind: "comparison-table";
  readonly title?: string | undefined;
  readonly headers: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly caption?: string | undefined;
}

export const COMPARISON_YES_MARK = "\u2713";
export const COMPARISON_NO_MARK = String.fromCharCode(0x2014);

export function isComparisonTable(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): boolean {
  if (headers.length < 3 || rows.length === 0) return false;
  return rows.every(
    (row) =>
      row.length >= headers.length &&
      row.slice(1).every((cell) => {
        const trimmed = cell.trim();
        return trimmed === COMPARISON_YES_MARK || trimmed === COMPARISON_NO_MARK;
      }),
  );
}

function buildKeyedColumns(headers: ReadonlyArray<string>): ReadonlyArray<{
  readonly key: string;
  readonly label: string;
  readonly isFirst: boolean;
}> {
  const seen = new Map<string, number>();
  return headers.map((label, pos) => {
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    return { key: count === 1 ? label : `${label}#${count}`, label, isFirst: pos === 0 };
  });
}

function buildKeyedRows(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  columns: ReadonlyArray<{ readonly key: string }>,
): ReadonlyArray<{
  readonly key: string;
  readonly cells: ReadonlyArray<{
    readonly key: string;
    readonly value: string;
    readonly isFirst: boolean;
  }>;
}> {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = row.join("\u001f");
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const rowKey = count === 1 ? base : `${base}#${count}`;
    const cellSeen = new Map<string, number>();
    const cells = row.map((value, pos) => {
      const colKey = columns[pos]?.key ?? value;
      const cellCount = (cellSeen.get(colKey) ?? 0) + 1;
      cellSeen.set(colKey, cellCount);
      return {
        key: `${rowKey}:${colKey}#${cellCount}`,
        value,
        isFirst: pos === 0,
      };
    });
    return { key: rowKey, cells };
  });
}

export function ComparisonTable({ data }: { readonly data: OpenBotComparisonTableCardData }) {
  const gt = useGT();
  const label = data.title ?? gt`Comparison table`;
  const columns = buildKeyedColumns(data.headers);
  const rows = buildKeyedRows(data.rows, columns);

  return (
    <figure className="m-0 flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card text-sm text-card-foreground">
      {data.title ? (
        <header className="border-b border-border/60 bg-muted/30 px-3 py-2 text-xs font-medium text-foreground">
          {data.title}
        </header>
      ) : null}
      <ScrollArea radius="none" chainVerticalScroll scrollFade className="w-full max-w-full">
        <table aria-label={label} className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border/70 bg-muted/25">
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={
                    column.isFirst
                      ? "px-3 py-2 font-medium text-foreground"
                      : "px-3 py-2 text-center font-medium text-foreground"
                  }
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {rows.map((row) => (
              <tr key={row.key} className="hover:bg-muted/20">
                {row.cells.map((cell) => {
                  const trimmed = cell.value.trim();
                  if (cell.isFirst) {
                    return (
                      <th
                        key={cell.key}
                        scope="row"
                        className="px-3 py-2 font-medium text-foreground"
                      >
                        {cell.value}
                      </th>
                    );
                  }
                  if (trimmed === COMPARISON_YES_MARK) {
                    return (
                      <td key={cell.key} className="px-3 py-2 text-center">
                        <span
                          aria-label={gt`Yes`}
                          className="inline-flex size-5 items-center justify-center rounded-full bg-success/15 text-success"
                        >
                          <CheckIcon className="size-3.5" aria-hidden />
                        </span>
                      </td>
                    );
                  }
                  if (trimmed === COMPARISON_NO_MARK) {
                    return (
                      <td key={cell.key} className="px-3 py-2 text-center">
                        <span
                          aria-label={gt`No`}
                          className="inline-flex size-5 items-center justify-center rounded-full bg-muted text-muted-foreground"
                        >
                          <MinusIcon className="size-3.5" aria-hidden />
                        </span>
                      </td>
                    );
                  }
                  return (
                    <td key={cell.key} className="px-3 py-2 text-center text-muted-foreground">
                      {cell.value}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
      {data.caption ? (
        <figcaption className="border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
          {data.caption}
        </figcaption>
      ) : null}
    </figure>
  );
}
