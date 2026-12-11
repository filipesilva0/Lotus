// Small text helpers.
export function capitalize(word) {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

export function titleCase(sentence) {
  return sentence.split(' ').map(capitalize).join(' ');
}

export function truncate(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max - 3) + '...';
}

export function countWords(text) {
  return text.split(/\s+/).filter(Boolean).length;
}
