/**
 * Long documents in the upload pipeline. A whole textbook can be a million tokens: too big for
 * one Claude request, and far over the per-minute token limit. The upload reads such documents in
 * sections of whole pages instead, then combines what each section gave. Documents that fit in one
 * section are read in one request, exactly as before.
 */

/** Characters of text per Claude request: about 150K tokens, well inside Claude's limit. */
export const SECTION_CHARS = 400_000;
/** Sections read at the same time (the topics and the summary each run this many). */
export const SECTIONS_AT_ONCE = 2;
/** Pages tagged with a topic at the same time. */
export const PAGES_AT_ONCE = 16;

export interface Section {
  /** 1-based, inclusive. */
  firstPage: number;
  lastPage: number;
  text: string;
}

export interface Topic {
  topic: string;
  shortDescription: string;
}

/**
 * Groups pages, in order, into sections of at most `maxChars` characters, joined the same way the
 * upload joins the whole document. A single page longer than a section (a long text file read as
 * one piece) is cut into section-sized pieces.
 */
export function splitIntoSections(
  pages: string[],
  maxChars = SECTION_CHARS,
): Section[] {
  const pieces = pages.flatMap((text, index) => {
    if (text.length <= maxChars) return [{ page: index + 1, text }];
    const cut: { page: number; text: string }[] = [];
    for (let start = 0; start < text.length; start += maxChars) {
      cut.push({ page: index + 1, text: text.slice(start, start + maxChars) });
    }
    return cut;
  });

  const sections: Section[] = [];
  let current: { page: number; text: string }[] = [];
  let size = 0;
  const close = () => {
    if (!current.length) return;
    sections.push({
      firstPage: current[0].page,
      lastPage: current[current.length - 1].page,
      text: current.map((piece) => piece.text).join('\n'),
    });
    current = [];
    size = 0;
  };

  for (const piece of pieces) {
    const added = piece.text.length + (current.length ? 1 : 0);
    if (current.length && size + added > maxChars) close();
    size += piece.text.length + (current.length ? 1 : 0);
    current.push(piece);
  }
  close();
  return sections;
}

/**
 * Runs `run` over `items`, at most `limit` at a time; the results keep the items' order. After a
 * failure no new item starts, and the first error is thrown once the ones already running finish.
 */
export async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;

  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await run(items[index], index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };

  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    worker,
  );
  const settled = await Promise.allSettled(workers);
  const failure = settled.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );
  if (failure) throw failure.reason;
  return results;
}

const pagesLabel = (section: Section) =>
  section.firstPage === section.lastPage
    ? `page ${section.firstPage}`
    : `pages ${section.firstPage}–${section.lastPage}`;

/** Asks Claude to combine the topics found in each section into one list for the document. */
export const mergeSectionTopicsPrompt = (
  sections: Section[],
  topicLists: Topic[][],
) => `
These topic lists come from consecutive parts of one long document (a textbook or a long set of notes), which was read one part at a time. Combine them into one list of topics for the whole document.

**HOW TO COMBINE THEM:**
- Merge topics that cover the same subject. This happens most where one part ends and the next begins: the same chapter can show up at the end of one part and the start of the next, under a slightly different name.
- Keep every other topic, even if the list ends up long. A long document has many chapters, and each distinct area should stay its own topic.
- Merge the "Introduction", "Course Information" and "Reference Materials" topics of different parts into one of each.
- Keep the topics in the order they appear in the document.
- Each topic has a unique name and a 1-2 sentence description of what it covers.

${sections
  .map(
    (section, index) =>
      `**PART ${index + 1} (${pagesLabel(section)})**\n${(
        topicLists[index] ?? []
      )
        .map((topic) => `- ${topic.topic}: ${topic.shortDescription}`)
        .join('\n')}`,
  )
  .join('\n\n')}
`;

/** The section summaries, labelled, as the source text for the summary of the whole document. */
export const sectionSummariesText = (
  sections: Section[],
  summaries: string[],
) =>
  `This is a long document that was read one part at a time. Below is a summary of each part, in order.\n\n${sections
    .map(
      (section, index) =>
        `## Part ${index + 1} (${pagesLabel(section)})\n${summaries[index] ?? ''}`,
    )
    .join('\n\n')}`;

/** Drops topics whose name repeats one already in the list. */
export function dedupeTopics(topics: Topic[]): Topic[] {
  const seen = new Set<string>();
  return topics.filter((topic) => {
    const key = topic.topic.toLowerCase().trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
