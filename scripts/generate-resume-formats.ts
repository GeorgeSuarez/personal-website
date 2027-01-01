/**
 * Regenerates the TXT, Markdown, HTML, and PDF resume variants from the DOCX source of truth.
 *
 * The DOCX at public/George_Suarez_Resume.docx is canonical, and it is read as a whole
 * document rather than against a fixed template: a header table (or the paragraphs above the
 * first section) supplies the name and contact lines, and each known section heading opens a
 * section whose paragraphs become entries, notes, and bullets. Bold and italic runs become
 * emphasis, so a resume exported from Google Docs renders faithfully; run
 * `npm run generate:resume` after replacing it and `npm run generate:resume:check` to validate
 * the derived files.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { format } from "oxfmt";
import { renderWithChrome } from "./chrome-render.ts";

const repositoryRoot = path.join(import.meta.dirname, "..");

const publicDirectory = path.join(repositoryRoot, "public");

const resumeBaseName = "George_Suarez_Resume";

const resumeDocxPath = path.join(publicDirectory, `${resumeBaseName}.docx`);

const resumePdfPath = path.join(publicDirectory, `${resumeBaseName}.pdf`);

const pdfSignature = "%PDF-";

const pdfHeaderByteLength = 8;

/**
 * Section headings the resume may use, uppercase. A paragraph with one of these names opens a
 * new section; every other paragraph stays inside the section it appears in.
 */
const resumeSectionHeadings: ReadonlySet<string> = new Set([
  "SUMMARY",
  "SKILLS",
  "TECHNICAL SKILLS",
  "TECHNOLOGIES AND LANGUAGES",
  "PROJECTS",
  "EXPERIENCE",
  "WORK EXPERIENCE",
  "PROFESSIONAL EXPERIENCE",
  "EDUCATION",
]);

type ContactPart = {
  readonly text: string;
  readonly href: string | null;
};

type ResumeEntry = {
  readonly heading: string;
  readonly notes: ReadonlyArray<string>;
  readonly bullets: ReadonlyArray<string>;
};

type ResumeSection = {
  readonly title: string;
  readonly entries: ReadonlyArray<ResumeEntry>;
};

type ResumeDocument = {
  readonly name: string;
  readonly headline: string;
  readonly contactLines: ReadonlyArray<ReadonlyArray<ContactPart>>;
  readonly sections: ReadonlyArray<ResumeSection>;
};

type ResumeHeader = {
  readonly name: string;
  readonly headline: string;
  readonly contactLineTexts: ReadonlyArray<string>;
};

type ResumeLine = {
  /** Inline text, with `**bold**`, `*italic*`, and `[label](href)` markup kept intact. */
  readonly text: string;
  readonly isBullet: boolean;
  readonly isItalic: boolean;
};

type ResumeSectionLines = {
  readonly title: string;
  readonly lines: ReadonlyArray<ResumeLine>;
};

type ResumeBodySplit = {
  readonly leadingLines: ResumeLine[];
  readonly groups: ResumeSectionLines[];
};

type InlineSegment = {
  readonly text: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly href: string | null;
};

type MutableResumeEntry = {
  heading: string;
  notes: string[];
  bullets: string[];
};

type RenderedResumeFile = {
  readonly fileName: string;
  readonly content: string;
  readonly formatWithOxfmt: boolean;
};

const paragraphPattern = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;

/** Hyperlinks, runs, and breaks inside one paragraph; hyperlinks are consumed as a unit. */
const inlineBlockPattern =
  /<w:hyperlink\b([^>]*)>([\s\S]*?)<\/w:hyperlink>|<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>|<w:tab\s*\/>|<w:br\s*\/>/g;

/** A Word run toggle such as `<w:b/>`; `<w:b w:val="0"/>` switches it off. */
const runTogglePatterns = {
  bold: /<w:b(?:\s[^>]*)?\/?>/,
  italic: /<w:i(?:\s[^>]*)?\/?>/,
} as const;

const runTextPattern = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g;

/** A Word run toggle such as `<w:b/>`; `<w:b w:val="0"/>` switches it off. */
const headerTablePattern = /<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/;

const relationshipPattern = /<Relationship\b([^>]*)\/>/g;

const bulletPattern = /<w:numPr(?:\s|>)/;

const phonePattern = /^[\d\s\-()+]+$/;

const markdownLinkPattern = /\[([^\]]+)\]\(([^)]+)\)/g;

const inlineMarkupPattern =
  /\[([^\]]+)\]\(([^)]+)\)|\*\*\*([^*]+)\*\*\*|\*\*([^*]+)\*\*|\*([^*]+)\*/;

/** Reads external links from the DOCX relationships so resume links survive format conversion. */
function readResumeHyperlinkTargets(relationshipsXml: string): Map<string, string> {
  const targets = new Map<string, string>();

  for (const relationshipMatch of relationshipsXml.matchAll(relationshipPattern)) {
    const attributes = relationshipMatch[1] ?? "";
    const relationshipType = /\bType="([^"]+)"/.exec(attributes)?.[1];
    const relationshipId = /\bId="([^"]+)"/.exec(attributes)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attributes)?.[1];
    const targetMode = /\bTargetMode="([^"]+)"/.exec(attributes)?.[1];

    if (
      relationshipType?.endsWith("/hyperlink") &&
      targetMode === "External" &&
      relationshipId &&
      target
    ) {
      targets.set(relationshipId, decodeXmlEntities(target));
    }
  }

  return targets;
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll(/&#(\d+);/g, (_match: string, code: string) => String.fromCodePoint(Number(code)))
    .replaceAll(/&#x([0-9a-fA-F]+);/g, (_match: string, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/** Reads one run's text, keeping tabs and line breaks as `\t` and `\n`. */
function readRunText(runXml: string): string {
  let text = "";

  for (const match of runXml.matchAll(runTextPattern)) {
    if (match[1] !== undefined) {
      text += decodeXmlEntities(match[1]);
    } else if (match[0].startsWith("<w:tab")) {
      text += "\t";
    } else {
      text += "\n";
    }
  }

  return text;
}

/** Reads a Word run toggle such as `<w:b/>`; `<w:b w:val="0"/>` switches it off. */
function readRunToggle(runXml: string, pattern: RegExp): boolean {
  const runPropertiesXml = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(runXml)?.[1];

  if (runPropertiesXml === undefined) return false;

  const match = pattern.exec(runPropertiesXml);

  if (match === null) return false;

  const value = /\bw:val="([^"]+)"/.exec(match[0])?.[1];

  return value === undefined || !["0", "false", "off"].includes(value.toLowerCase());
}

/** Merges neighbouring runs that share formatting so emphasis markers stay readable. */
function mergeInlineSegments(segments: ReadonlyArray<InlineSegment>): InlineSegment[] {
  const merged: InlineSegment[] = [];

  for (const segment of segments) {
    if (segment.text === "") continue;

    const previous = merged.at(-1);

    if (
      previous !== undefined &&
      previous.bold === segment.bold &&
      previous.italic === segment.italic &&
      previous.href === segment.href
    ) {
      merged.splice(-1, 1, { ...previous, text: previous.text + segment.text });

      continue;
    }

    merged.push(segment);
  }

  return merged;
}

/** Reads a paragraph's runs into formatted segments, resolving hyperlink relationships. */
function readInlineSegments(
  paragraphXml: string,
  hyperlinkTargets: ReadonlyMap<string, string>,
): ReadonlyArray<InlineSegment> {
  const segments: InlineSegment[] = [];

  for (const tokenMatch of paragraphXml.matchAll(inlineBlockPattern)) {
    const [tokenText, hyperlinkAttributes, hyperlinkXml, runXml] = tokenMatch;

    if (hyperlinkAttributes !== undefined) {
      const relationshipId = /\br:id="([^"]+)"/.exec(hyperlinkAttributes)?.[1];
      const target = relationshipId ? hyperlinkTargets.get(relationshipId) : undefined;

      for (const segment of readInlineSegments(hyperlinkXml ?? "", hyperlinkTargets)) {
        segments.push({ ...segment, href: segment.href ?? target ?? null });
      }

      continue;
    }

    if (runXml !== undefined) {
      segments.push({
        text: readRunText(runXml),
        bold: readRunToggle(runXml, runTogglePatterns.bold),
        italic: readRunToggle(runXml, runTogglePatterns.italic),
        href: null,
      });

      continue;
    }

    segments.push({
      text: tokenText.startsWith("<w:tab") ? "\t" : "\n",
      bold: false,
      italic: false,
      href: null,
    });
  }

  return mergeInlineSegments(segments);
}

/** Wraps emphasis markers around the text, leaving surrounding whitespace outside them. */
function wrapEmphasis(text: string, marker: string): string {
  const leadingWhitespace = /^\s*/.exec(text)?.[0] ?? "";
  const trailingWhitespace = /\s*$/.exec(text)?.[0] ?? "";
  const core = text.slice(leadingWhitespace.length, text.length - trailingWhitespace.length);

  return core === "" ? text : `${leadingWhitespace}${marker}${core}${marker}${trailingWhitespace}`;
}

function serializeInlineSegment(segment: InlineSegment): string {
  const text = segment.href === null ? segment.text : `[${segment.text}](${segment.href})`;

  if (segment.bold && segment.italic) return wrapEmphasis(text, "***");

  if (segment.bold) return wrapEmphasis(text, "**");

  if (segment.italic) return wrapEmphasis(text, "*");

  return text;
}

/** A paragraph counts as a sub-line when every visible run is italic. */
function isItalicParagraph(segments: ReadonlyArray<InlineSegment>): boolean {
  const visibleSegments = segments.filter((segment) => segment.text.trim() !== "");

  return visibleSegments.length > 0 && visibleSegments.every((segment) => segment.italic);
}

/** Reads DOCX paragraphs, preserving line breaks, links, emphasis, and list bullets. */
function readResumeLines(
  documentXml: string,
  hyperlinkTargets: ReadonlyMap<string, string>,
): ResumeLine[] {
  const lines: ResumeLine[] = [];

  for (const paragraphMatch of documentXml.matchAll(paragraphPattern)) {
    const paragraphXml = paragraphMatch[1] ?? "";
    const isBullet = bulletPattern.test(paragraphXml);
    const segments = readInlineSegments(paragraphXml, hyperlinkTargets);
    const isItalic = isItalicParagraph(segments);
    const paragraphText = segments.map(serializeInlineSegment).join("");

    for (const line of paragraphText.split("\n")) {
      const trimmedLine = line.trim();

      if (trimmedLine) lines.push({ text: trimmedLine, isBullet, isItalic });
    }
  }

  return lines;
}

/** Reads the first row of the resume's header table, one entry per cell. */
function readResumeHeaderCells(
  documentXml: string,
  hyperlinkTargets: ReadonlyMap<string, string>,
): ReadonlyArray<ReadonlyArray<ResumeLine>> {
  const tableXml = headerTablePattern.exec(documentXml)?.[0];

  if (tableXml === undefined) return [];

  const rowPattern = /<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/;
  const cellPattern = /<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/g;
  const firstRowXml = rowPattern.exec(tableXml)?.[1];

  if (firstRowXml === undefined) return [];

  const cells: ResumeLine[][] = [];

  for (const cellMatch of firstRowXml.matchAll(cellPattern)) {
    cells.push(readResumeLines(cellMatch[1] ?? "", hyperlinkTargets));
  }

  return cells;
}

/** A header line is contact information when it carries an address, phone number, or handle. */
function isContactInformationLine(text: string): boolean {
  const plainText = stripInlineMarkup(text);

  return /[@\d]/.test(plainText) || plainText.includes(".") || plainText.includes("/");
}

/**
 * Splits the header into a name, optional headline, and contact lines. A header table keeps one
 * contact line per cell; a plain header falls back to the first two paragraphs before the first
 * section heading.
 */
function readResumeHeader(
  headerCells: ReadonlyArray<ReadonlyArray<ResumeLine>>,
  leadingLines: ReadonlyArray<ResumeLine>,
): ResumeHeader {
  if (headerCells.length === 0) {
    const [name = "", headline = "", ...contactLines] = leadingLines.map((line) => line.text);

    return { name, headline, contactLineTexts: contactLines };
  }

  const nameCell = headerCells.find((cell) =>
    cell.every((line) => !isContactInformationLine(line.text)),
  );

  const contactLineTexts: string[] = [];

  for (const cell of headerCells) {
    if (cell === nameCell) continue;

    const contactLineText = cell.map((line) => line.text).join(" | ");

    if (contactLineText) contactLineTexts.push(contactLineText);
  }

  return {
    name: nameCell?.[0]?.text ?? headerCells[0]?.[0]?.text ?? "",
    headline: nameCell?.[1]?.text ?? "",
    contactLineTexts,
  };
}

/** Splits the body into the paragraphs above the first heading and one group per heading. */
function splitResumeSections(lines: ReadonlyArray<ResumeLine>): ResumeBodySplit {
  const leadingLines: ResumeLine[] = [];
  const groups: Array<{ title: string; lines: ResumeLine[] }> = [];
  let currentLines: ResumeLine[] | null = null;

  for (const line of lines) {
    const plainText = line.isBullet ? "" : stripInlineMarkup(line.text);

    if (plainText !== "" && resumeSectionHeadings.has(plainText.toUpperCase())) {
      currentLines = [];

      groups.push({ title: plainText, lines: currentLines });

      continue;
    }

    if (currentLines === null) {
      leadingLines.push(line);
    } else {
      currentLines.push(line);
    }
  }

  return { leadingLines, groups };
}

/** Groups a section's lines into entries: a paragraph opens one, bullets fill the last. */
function buildResumeEntries(lines: ReadonlyArray<ResumeLine>): ResumeEntry[] {
  const entries: MutableResumeEntry[] = [];

  for (const line of lines) {
    const currentEntry = entries.at(-1);

    if (line.isBullet) {
      if (currentEntry === undefined) {
        entries.push({ heading: "", notes: [], bullets: [line.text] });
      } else {
        currentEntry.bullets.push(line.text);
      }

      continue;
    }

    if (currentEntry !== undefined && line.isItalic && currentEntry.bullets.length === 0) {
      currentEntry.notes.push(line.text);

      continue;
    }

    entries.push({ heading: line.text, notes: [], bullets: [] });
  }

  return entries;
}

function buildResumeSections(groups: ReadonlyArray<ResumeSectionLines>): ResumeSection[] {
  const sections: ResumeSection[] = [];

  for (const group of groups) {
    const entries = buildResumeEntries(group.lines);

    if (entries.length > 0) sections.push({ title: group.title, entries });
  }

  return sections;
}

/** Converts one contact fragment into its visible text and optional web or mail link. */
function parseResumeContactPart(part: string): ContactPart {
  const markdownLink = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);

  if (markdownLink) {
    return { text: markdownLink[1] ?? part, href: markdownLink[2] ?? null };
  }

  return { text: part, href: resolveContactHref(part) };
}

/** Parses the canonical DOCX into the resume's header and its own sections. */
function parseResumeDocument(
  documentXml: string,
  hyperlinkTargets: ReadonlyMap<string, string>,
): ResumeDocument {
  const headerCells = readResumeHeaderCells(documentXml, hyperlinkTargets);
  const bodyLines = readResumeLines(documentXml.replace(headerTablePattern, ""), hyperlinkTargets);
  const { leadingLines, groups } = splitResumeSections(bodyLines);
  const header = readResumeHeader(headerCells, leadingLines);
  const sections = buildResumeSections(groups);

  // With a header table the paragraphs above the first heading are the resume's own summary.
  if (headerCells.length > 0) {
    const leadingEntries = buildResumeEntries(leadingLines);

    if (leadingEntries.length > 0) sections.unshift({ title: "", entries: leadingEntries });
  }

  return {
    name: header.name,
    headline: header.headline,
    contactLines: header.contactLineTexts.map((line) =>
      line
        .split("|")
        .map((part) => parseResumeContactPart(part.trim()))
        .filter((part) => part.text !== ""),
    ),
    sections,
  };
}

function resolveContactHref(text: string): string | null {
  if (text.includes("@")) return `mailto:${text}`;

  if (phonePattern.test(text)) {
    const digits = text.replace(/\D/g, "");

    return `tel:+${digits.length === 10 ? `1${digits}` : digits}`;
  }

  if (text.includes(".") && !text.includes(" ")) return `https://${text}`;

  return null;
}

/** Removes inline markup so plain-text output, headings, and comparisons read cleanly. */
function stripInlineMarkup(value: string): string {
  return value.replace(markdownLinkPattern, "$1").replaceAll("*", "");
}

/** Removes emphasis but keeps links, so headings never fake their own weight. */
function stripEmphasis(value: string): string {
  return value.replaceAll("*", "");
}

function formatContactPartMarkdown(part: ContactPart): string {
  return part.href === null ? part.text : `[${part.text}](${part.href})`;
}

function renderResumeText(resume: ResumeDocument): string {
  const blocks: string[][] = [];
  const headerLines = [stripInlineMarkup(resume.name)];

  if (resume.headline) headerLines.push(stripInlineMarkup(resume.headline));

  for (const contactLine of resume.contactLines) {
    headerLines.push(contactLine.map((part) => stripInlineMarkup(part.text)).join(" | "));
  }

  blocks.push(headerLines);

  for (const section of resume.sections) {
    const sectionLines: string[] = [];

    if (section.title) sectionLines.push(stripInlineMarkup(section.title).toUpperCase());

    for (const entry of section.entries) {
      if (entry.heading) sectionLines.push(stripInlineMarkup(entry.heading));

      for (const note of entry.notes) sectionLines.push(stripInlineMarkup(note));

      sectionLines.push(...entry.bullets.map((bullet) => `- ${stripInlineMarkup(bullet)}`));
    }

    blocks.push(sectionLines);
  }

  return `${blocks.map((block) => block.join("\n")).join("\n\n")}\n`;
}

function renderResumeMarkdown(resume: ResumeDocument): string {
  const lines: string[] = [`# ${stripInlineMarkup(resume.name)}`];

  if (resume.headline) lines.push("", `## ${resume.headline}`);

  lines.push("");

  for (const contactLine of resume.contactLines) {
    lines.push(contactLine.map(formatContactPartMarkdown).join(" | "));
  }

  for (const section of resume.sections) {
    lines.push("", section.title ? `## ${stripInlineMarkup(section.title)}` : "");

    for (const entry of section.entries) {
      const hasEntryLines = entry.notes.length > 0 || entry.bullets.length > 0;

      if (entry.heading) {
        lines.push("", hasEntryLines ? `### ${stripEmphasis(entry.heading)}` : entry.heading);
      }

      lines.push(...entry.notes);

      if (entry.bullets.length > 0) lines.push("", ...entry.bullets.map((bullet) => `- ${bullet}`));
    }
  }

  return `${lines.join("\n")}\n`;
}

function renderInlineResumeHtml(value: string): string {
  let html = "";
  let remaining = value;

  for (;;) {
    const match = inlineMarkupPattern.exec(remaining);

    if (match === null) {
      return html + escapeHtml(remaining);
    }

    const matchIndex = match.index;
    html += escapeHtml(remaining.slice(0, matchIndex));

    const [, linkLabel, linkHref, boldItalic, bold, italic] = match;

    if (linkLabel !== undefined && linkHref !== undefined) {
      html += `<a href="${escapeHtml(linkHref)}">${renderInlineResumeHtml(linkLabel)}</a>`;
    } else if (boldItalic !== undefined) {
      html += `<strong><em>${renderInlineResumeHtml(boldItalic)}</em></strong>`;
    } else if (bold !== undefined) {
      html += `<strong>${renderInlineResumeHtml(bold)}</strong>`;
    } else if (italic !== undefined) {
      html += `<em>${renderInlineResumeHtml(italic)}</em>`;
    }

    remaining = remaining.slice(matchIndex + match[0].length);
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": {
        return "&amp;";
      }

      case "<": {
        return "&lt;";
      }

      case ">": {
        return "&gt;";
      }

      case '"': {
        return "&quot;";
      }

      case "'": {
        return "&#39;";
      }

      default: {
        return character;
      }
    }
  });
}

const resumeHtmlStyle = `
  @page { size: Letter; margin: 0.42in 0.58in 0.42in 0.58in; }
  html { font-size: 10pt; }
  body {
    font-family: Arial, "Helvetica Neue", Helvetica, sans-serif;
    color: #1a1a1a; font-size: 9.8pt; line-height: 1.265;
    margin: 0; padding: 0;
    -webkit-font-smoothing: antialiased;
  }
  h1 {
    font-size: 18.5pt; line-height: 1.1; margin: 0 0 2pt 0;
    color: #0d2b57; letter-spacing: -0.3pt;
  }
  h1 + p { margin: 0; font-size: 9.2pt; line-height: 1.45; color: #333; }
  h2 {
    font-size: 9.4pt; text-transform: uppercase; letter-spacing: 0.8pt;
    color: #0d2b57; margin: 8.5pt 0 3.5pt 0; padding-bottom: 1.4pt;
    border-bottom: 0.8pt solid #0d2b57; page-break-after: avoid;
  }
  h3 {
    font-size: 9.9pt; margin: 6pt 0 0.5pt 0; color: #111;
    page-break-after: avoid;
  }
  h3 + p { margin-top: 0; }
  p { margin: 0 0 2.6pt 0; }
  ul { margin: 1.5pt 0 3.5pt 0; padding-left: 13pt; }
  li { margin: 0 0 1.5pt 0; padding-left: 1pt; }
  li > p { margin: 0; }
  a { color: inherit; text-decoration: none; }
  code { white-space: nowrap; }
  strong { color: #111; }
  em { color: #444; }
  hr { border: 0; border-top: 0.8pt solid #0d2b57; margin: 10pt 0; }
`;

/** Renders the complete resume HTML in the same compact navy-and-Arial layout as the PDF. */
function renderResumeHtml(resume: ResumeDocument): string {
  const lines: string[] = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8" />',
    `  <title>${escapeHtml(stripInlineMarkup(resume.name))} Resume</title>`,
    "  <style>",
    resumeHtmlStyle.trimEnd(),
    "  </style>",
    "</head>",
    '<body class="resume">',
    `<h1>${escapeHtml(stripInlineMarkup(resume.name))}</h1>`,
  ];

  if (resume.headline) {
    lines.push(`<h2>${renderInlineResumeHtml(resume.headline)}</h2>`);
  }

  if (resume.contactLines.length > 0) {
    lines.push(
      `<p>${resume.contactLines
        .map((contactLine) =>
          contactLine
            .map((part) =>
              part.href === null
                ? escapeHtml(part.text)
                : `<a href="${escapeHtml(part.href)}">${escapeHtml(part.text)}</a>`,
            )
            .join(" | "),
        )
        .join("<br />\n")}</p>`,
    );
  }

  for (const section of resume.sections) {
    if (section.title) lines.push(`<h2>${renderInlineResumeHtml(section.title)}</h2>`);

    for (const entry of section.entries) {
      const hasEntryLines = entry.notes.length > 0 || entry.bullets.length > 0;

      if (entry.heading) {
        const entryHeading = renderInlineResumeHtml(stripEmphasis(entry.heading));

        lines.push(hasEntryLines ? `<h3>${entryHeading}</h3>` : `<p>${entryHeading}</p>`);
      }

      lines.push(
        ...entry.notes.map((note) => `<p class="entry-note">${renderInlineResumeHtml(note)}</p>`),
      );

      if (entry.bullets.length > 0) {
        lines.push(
          "<ul>",
          ...entry.bullets.map((bullet) => `<li>${renderInlineResumeHtml(bullet)}</li>`),
          "</ul>",
        );
      }
    }
  }

  lines.push("</body>", "</html>", "");

  return lines.join("\n");
}

async function formatResumeGeneratedFile(fileName: string, source: string): Promise<string> {
  const result = await format(fileName, source);
  const firstError = result.errors[0];

  if (firstError) {
    throw new Error(`Resume format error for ${fileName}: ${firstError.message}`);
  }

  return result.code;
}

/** Checks that the committed resume PDF is present and has a PDF signature. */
function isResumePdfValid(): boolean {
  if (!existsSync(resumePdfPath)) {
    console.error(`Missing public/${resumeBaseName}.pdf. Run: npm run generate:resume`);

    return false;
  }

  const header = readFileSync(resumePdfPath).subarray(0, pdfHeaderByteLength).toString("latin1");

  if (!header.startsWith(pdfSignature)) {
    console.error(`Invalid resume PDF at public/${resumeBaseName}.pdf.`);

    return false;
  }

  return true;
}

async function main(): Promise<void> {
  const archive = unzipSync(new Uint8Array(readFileSync(resumeDocxPath)));
  const documentXml = archive["word/document.xml"];
  const relationshipsXml = archive["word/_rels/document.xml.rels"];

  if (!documentXml || !relationshipsXml) {
    throw new Error(`Resume source DOCX is missing document content or links: ${resumeDocxPath}`);
  }

  const hyperlinkTargets = readResumeHyperlinkTargets(strFromU8(relationshipsXml));
  const resume = parseResumeDocument(strFromU8(documentXml), hyperlinkTargets);
  const isCheckMode = process.argv.includes("--check");

  const generatedFiles: ReadonlyArray<RenderedResumeFile> = [
    {
      fileName: `${resumeBaseName}.txt`,
      content: renderResumeText(resume),
      formatWithOxfmt: false,
    },
    {
      fileName: `${resumeBaseName}.md`,
      content: renderResumeMarkdown(resume),
      formatWithOxfmt: true,
    },
    {
      fileName: `${resumeBaseName}.html`,
      content: renderResumeHtml(resume),
      formatWithOxfmt: true,
    },
  ];

  const formattedFiles = await Promise.all(
    generatedFiles.map(async (generatedFile) => ({
      generatedFile,
      content: generatedFile.formatWithOxfmt
        ? await formatResumeGeneratedFile(generatedFile.fileName, generatedFile.content)
        : generatedFile.content,
    })),
  );

  let hasStaleResumeFile = false;

  for (const { generatedFile, content } of formattedFiles) {
    const targetPath = path.join(publicDirectory, generatedFile.fileName);

    if (isCheckMode) {
      let existingContent = "";

      try {
        existingContent = readFileSync(targetPath, "utf8");
      } catch {
        // A missing generated resume file counts as stale.
      }

      if (existingContent !== content) {
        hasStaleResumeFile = true;
        console.error(`Out-of-date resume file: public/${generatedFile.fileName}`);
      }

      continue;
    }

    writeFileSync(targetPath, content);
    console.log(`Wrote public/${generatedFile.fileName}`);
  }

  if (isCheckMode) {
    if (!isResumePdfValid()) hasStaleResumeFile = true;

    if (hasStaleResumeFile) {
      console.error(
        "Resume formats are stale. Run `npm run generate:resume` and commit the generated files.",
      );
      process.exitCode = 1;

      return;
    }

    console.log("Resume formats are up to date.");

    return;
  }

  const pdfRendered = await renderWithChrome({
    label: `${resumeBaseName}.pdf`,
    outputPath: resumePdfPath,
    target: pathToFileURL(path.join(publicDirectory, `${resumeBaseName}.html`)).href,
    chromeArgs: ["--no-pdf-header-footer", `--print-to-pdf=${resumePdfPath}`],
  });

  if (!pdfRendered || !isResumePdfValid()) {
    process.exitCode = 1;

    return;
  }

  console.log(`Wrote public/${resumeBaseName}.pdf`);
}

await main();
