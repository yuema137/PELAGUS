/**
 * The blocks a page is made of, as Markdown that reads well in a terminal
 * and renders on GitHub: a heading, paragraphs wrapped at 99 columns, lists,
 * tables, and the closing line of next actions. One wrap rule: greedy, never
 * splitting a word, a code span or a link; in a list of next actions, never
 * splitting an action.
 */

/** The widest a wrapped line may be. */
export const WIDTH = 99;

/** A page: its blocks, each separated by an empty line; absent blocks are left out. */
export function page(blocks: (string | undefined)[]): string {
  return `${blocks.filter((b): b is string => b !== undefined && b !== "").join("\n\n")}\n`;
}

export function heading(text: string): string {
  return `# ${text}`;
}

/** A paragraph, wrapped. */
export function paragraph(text: string): string {
  return wrap(pieces(text)).join("\n");
}

/** A bulleted list; an item's further lines are indented under its text. */
export function list(items: string[]): string {
  return items.map((item) => wrap(pieces(item), "- ", "  ").join("\n")).join("\n");
}

/** A table; cells are shown as given (escape them with `cell`). */
export function table(header: string[], rows: string[][]): string {
  const line = (cells: string[]) => `|${cells.map((c) => (c === "" ? " " : ` ${c} `)).join("|")}|`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

/** Text safe inside a table cell: a `|` escaped, a line break shown as `<br>`. */
export function cell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll("\r\n", "<br>").replaceAll("\n", "<br>");
}

/** The closing line of next actions, `**Next.** a · b · c`, wrapped between actions only; the label stays with the first. */
export function nextActions(actions: string[]): string | undefined {
  if (actions.length === 0) return undefined;
  const units = actions.map((action, i) => (i < actions.length - 1 ? `${action} ·` : action));
  return wrap([`**Next.** ${units[0]}`, ...units.slice(1)]).join("\n");
}

/** A code span. */
export function code(text: string): string {
  return `\`${text}\``;
}

/** Greedy wrap of pieces at WIDTH: the first line starts with `first`, the others with `rest`. */
export function wrap(units: string[], first = "", rest = ""): string[] {
  const lines: string[] = [];
  let line = first;
  let empty = true;
  for (const unit of units) {
    if (!empty && line.length + 1 + unit.length > WIDTH) {
      lines.push(line);
      line = rest;
      empty = true;
    }
    line += empty ? unit : ` ${unit}`;
    empty = false;
  }
  lines.push(line);
  return lines;
}

/** The pieces of a text: words, with each code span and each link kept whole. */
export function pieces(text: string): string[] {
  const found: string[] = [];
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const whole = atomAt(text, i);
    if (whole) {
      current += whole;
      i += whole.length - 1;
    } else if (text[i] === " ") {
      if (current) found.push(current);
      current = "";
    } else current += text[i];
  }
  if (current) found.push(current);
  return found;
}

/** A code span or a Markdown link starting at `i`, if one does. */
function atomAt(text: string, i: number): string | undefined {
  const rest = text.slice(i);
  if (rest.startsWith("`")) {
    const end = rest.indexOf("`", 1);
    return end > 0 ? rest.slice(0, end + 1) : undefined;
  }
  return rest.startsWith("[") ? /^\[[^\]]*\]\([^)\s]*\)/.exec(rest)?.[0] : undefined;
}
