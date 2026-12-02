import {
  findLabel,
  htmlToText,
  ideaKey,
  pageContentToText,
  keepIdeasOnPage,
  toConcept,
  toTerms,
} from './deepDive';

describe('Deep Dive', () => {
  it('reads the text of a simplified page', () => {
    expect(htmlToText('<h2>Self&nbsp;attention</h2><p>Each word <b>looks</b> at every other word.</p><ul><li>query</li><li>key</li></ul>'))
      .toBe('Self attention\nEach word looks at every other word.\nquery\nkey');
  });

  it('reads a simplified page stored as blocks', () => {
    expect(pageContentToText(JSON.stringify([
      { type: 'headingOne', text: '9 Scalars and vectors' },
      { type: 'paragraph', text: 'A scalar has <b>magnitude</b> only.' },
      { type: 'bullet', text: '' },
    ]))).toBe('9 Scalars and vectors\nA scalar has magnitude only.');
    expect(pageContentToText('<p>Plain HTML</p>')).toBe('Plain HTML');
    expect(pageContentToText('[not json')).toBe('[not json');
  });

  it('makes one key for one idea', () => {
    expect(ideaKey('  Dot-Product ')).toBe('dot product');
    expect(ideaKey('Café au lait')).toBe('cafe au lait');
    expect(ideaKey('')).toBe('');
  });

  it('finds a label as the page writes it, whole words only', () => {
    const text = 'Take the Dot  product of the query with each key.';
    expect(findLabel(text, 'dot product')).toBe('Dot  product');
    expect(findLabel(text, 'key')).toBe('key');
    expect(findLabel('In self-attention, every word looks', 'ion')).toBeNull();
    expect(findLabel(text, 'softmax')).toBeNull();
    expect(findLabel(text, 'what (a) [regex]?')).toBeNull();
  });

  it('keeps only ideas that are on the page, once each, in order, up to the limit', () => {
    const text = 'Each word becomes vectors. Take the dot product, then a softmax.';
    const kept = keepIdeasOnPage(
      text,
      [
        { label: 'Dot product', key: 'dot product' },
        { label: 'tensor', key: 'tensor' },
        { label: 'vectors', key: 'Vector' },
        { label: 'dot product', key: 'dot product' },
        { label: 'softmax', key: 'softmax' },
      ],
      2,
    );
    expect(kept).toEqual([
      { label: 'dot product', key: 'dot product' },
      { label: 'vectors', key: 'vector' },
    ]);
  });

  it('turns the model answer for a page into its ideas', () => {
    const terms = toTerms(4, 'Scores go through a softmax.', {
      ideas: [
        { label: 'softmax', key: 'softmax', level: 'university' },
        { label: 'neural network', key: 'neural network', level: 'university' },
      ],
    });
    expect(terms).toEqual({ page: 4, ideas: [{ label: 'softmax', key: 'softmax', level: 'university' }] });
  });

  it('marks each idea underneath in the first paragraph that says it, and never one already on the path', () => {
    const concept = toConcept('dot product', 'dot product', ['vector'], {
      title: 'Dot product',
      level: 'secondary',
      paragraphs: [
        'A dot product takes two vectors and multiplies them number by number.',
        'Multiplies again here, and adds up the answers.',
        '  ',
      ],
      ideas: [
        { label: 'vectors', key: 'vector' },
        { label: 'multiplies', key: 'multiplication' },
        { label: 'adds up', key: 'addition' },
        { label: 'matrix', key: 'matrix' },
      ],
      basic: false,
    });
    expect(concept.paragraphs).toEqual([
      { text: 'A dot product takes two vectors and multiplies them number by number.', ideas: [{ label: 'multiplies', key: 'multiplication' }] },
      { text: 'Multiplies again here, and adds up the answers.', ideas: [{ label: 'adds up', key: 'addition' }] },
    ]);
  });

  it('marks nothing underneath an idea that is already basic', () => {
    const concept = toConcept('counting', 'counting', [], {
      title: '',
      level: 'primary',
      paragraphs: ['Counting is saying numbers in order: one, two, three.'],
      ideas: [{ label: 'numbers', key: 'number' }],
      basic: true,
    });
    expect(concept.title).toBe('counting');
    expect(concept.paragraphs[0].ideas).toEqual([]);
  });
});
