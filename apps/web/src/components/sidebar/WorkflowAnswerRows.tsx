import { useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

type AnswerFieldType = "text" | "number" | "integer" | "yes/no" | "list" | "choice";

interface AnswerRowDraft {
  readonly id: string;
  readonly name: string;
  readonly type: AnswerFieldType;
  readonly labels: string;
  readonly optional: boolean;
}

const ANSWER_TYPES: readonly AnswerFieldType[] = [
  "text",
  "number",
  "integer",
  "yes/no",
  "list",
  "choice",
];

const TYPE_ALIASES: Readonly<Record<string, AnswerFieldType>> = {
  text: "text",
  string: "text",
  number: "number",
  float: "number",
  integer: "integer",
  int: "integer",
  "yes/no": "yes/no",
  yesno: "yes/no",
  boolean: "yes/no",
  bool: "yes/no",
  list: "list",
  "list of text": "list",
  "text[]": "list",
  "string[]": "list",
  array: "list",
};

function splitChoiceLabels(raw: string): string[] {
  const cleaned = raw.replace(/^one of\s+/iu, "").trim();
  const sep = cleaned.includes("|") ? "|" : ",";
  return cleaned
    .split(sep)
    .map((part) =>
      part
        .replace(/[;\n]/gu, " ")
        .trim()
        .replace(/^["']|["']$/gu, ""),
    )
    .filter(Boolean);
}

function parseAnswerRows(text: string): AnswerRowDraft[] {
  const lines = text
    .split(/[\n;]/u)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.map((line, index) => {
    const colon = line.indexOf(":");
    const rawName = (colon < 0 ? line : line.slice(0, colon)).trim();
    const optional = rawName.endsWith("?");
    const name = optional ? rawName.slice(0, -1).trim() : rawName;
    const rawType = colon < 0 ? "text" : line.slice(colon + 1).trim();
    const normalized = rawType.toLowerCase().replace(/\s+/gu, " ");
    const mapped = TYPE_ALIASES[normalized];
    if (mapped) {
      return { id: `row-${index}`, name, type: mapped, labels: "", optional };
    }
    if (rawType.includes("|") || normalized.startsWith("one of ")) {
      return {
        id: `row-${index}`,
        name,
        type: "choice",
        labels: splitChoiceLabels(rawType).join(", "),
        optional,
      };
    }
    return { id: `row-${index}`, name, type: "text", labels: "", optional };
  });
}

function serializeAnswerRows(rows: readonly AnswerRowDraft[]): string {
  return rows
    .flatMap((row) => {
      const name = row.name.replace(/[:;\n]/gu, "").trim();
      if (!name) return [];
      const key = row.optional ? `${name}?` : name;
      if (row.type === "choice") {
        const labels = splitChoiceLabels(row.labels);
        const spec =
          labels.length === 0 ? "|" : labels.length === 1 ? `${labels[0]}|` : labels.join("|");
        return [`${key}: ${spec}`];
      }
      return [`${key}: ${row.type}`];
    })
    .join("\n");
}

export function WorkflowAnswerRows({
  value,
  locked,
  onChange,
}: {
  readonly value: string;
  readonly locked: boolean;
  readonly onChange: (next: string) => void;
}) {
  const gt = useGT();
  const rows = parseAnswerRows(value);

  const typeLabels: Readonly<Record<AnswerFieldType, string>> = {
    text: gt`Text`,
    number: gt`Number`,
    integer: gt`Integer`,
    "yes/no": gt`Yes / No`,
    list: gt`List`,
    choice: gt`Choice`,
  };

  const commitRows = (nextRows: readonly AnswerRowDraft[]) => {
    onChange(serializeAnswerRows(nextRows));
  };

  const updateRow = (index: number, patch: Partial<AnswerRowDraft>) => {
    const nextRows = rows.map((row, idx) => (idx === index ? { ...row, ...patch } : row));
    commitRows(nextRows);
  };

  const addRow = () => {
    const baseName = `field_${rows.length + 1}`;
    const existingNames = new Set(rows.map((row) => row.name));
    let candidate = baseName;
    let suffix = rows.length + 1;
    while (existingNames.has(candidate)) {
      suffix += 1;
      candidate = `field_${suffix}`;
    }
    commitRows([
      ...rows,
      { id: `row-${rows.length}`, name: candidate, type: "text", labels: "", optional: false },
    ]);
  };

  const removeRow = (index: number) => {
    commitRows(rows.filter((_, idx) => idx !== index));
  };

  return (
    <div className="grid min-w-0 gap-1.5 rounded-lg border border-border/70 bg-muted/20 p-2">
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {gt`No structured output fields yet. Add a field to parse typed answers.`}
        </p>
      ) : (
        rows.map((row, index) => (
          <div
            key={row.id}
            className="grid gap-1 rounded-md border border-border/60 bg-background/80 p-1.5"
          >
            <div className="flex min-w-0 items-center gap-1">
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  disabled={locked}
                  aria-label={gt`Field name`}
                  placeholder={gt`summary`}
                  value={row.name}
                  onChange={(e) => updateRow(index, { name: e.target.value })}
                />
              </div>
              <div className="w-24 shrink-0">
                <Select
                  value={row.type}
                  disabled={locked}
                  onValueChange={(next) => {
                    const matched = ANSWER_TYPES.find((item) => item === next);
                    if (matched) updateRow(index, { type: matched });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Field type`}>
                    <SelectValue>{typeLabels[row.type]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {ANSWER_TYPES.map((type) => (
                      <SelectItem key={type} value={type}>
                        {typeLabels[type]}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={locked}
                aria-label={gt`Remove field`}
                onClick={() => removeRow(index)}
              >
                <XIcon className="size-3.5" aria-hidden />
              </Button>
            </div>
            {row.type === "choice" ? (
              <Input
                size="sm"
                disabled={locked}
                aria-label={gt`Choice options`}
                placeholder={gt`high, medium, low`}
                value={row.labels}
                onChange={(e) => updateRow(index, { labels: e.target.value })}
              />
            ) : null}
          </div>
        ))
      )}
      <div>
        <Button type="button" size="xs" variant="outline" disabled={locked} onClick={addRow}>
          <PlusIcon className="size-3" aria-hidden />
          {gt`Add field`}
        </Button>
      </div>
    </div>
  );
}
