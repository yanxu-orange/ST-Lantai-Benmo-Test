import { DEFAULT_EVENT_WORDS } from './default-event-words.js';

const defaultLibraryIds = ['general', 'romance', 'legacy'];
const copyWords = words => words.map(word => ({ ...word }));

function matchesFactoryWords(words) {
  return words.length === DEFAULT_EVENT_WORDS.length && words.every((word, index) => {
    const original = DEFAULT_EVENT_WORDS[index];
    return word.id === original.id && word.name === original.name
      && word.definition === original.definition && word.enabled === original.enabled;
  });
}

export function getEventLibraries(generation) {
  const { eventWords, eventLibraries } = generation;
  if (eventLibraries) {
    const wordsById = new Map(eventWords.map(word => [word.id, word]));
    return eventLibraries.map(({ id, name, wordIds }) => ({
      id, name, words: copyWords(wordIds.map(wordId => wordsById.get(wordId))),
    }));
  }
  if (matchesFactoryWords(eventWords)) {
    return [
      { id: 'general', name: '通用', words: copyWords(eventWords.slice(0, 19)) },
      { id: 'romance', name: '恋爱', words: copyWords(eventWords.slice(19, 30)) },
      { id: 'special', name: '特殊事件', words: [{ ...eventWords[30], enabled: true }] },
    ];
  }
  return [{ id: 'legacy', name: '原有词库', words: copyWords(eventWords) }];
}

export function setEventLibraries(generation, libraries) {
  generation.eventWords = libraries.flatMap(library => copyWords(library.words));
  generation.eventLibraries = libraries.map(({ id, name, words }) => ({
    id, name, wordIds: words.map(word => word.id),
  }));
  return generation;
}

function selectedIds(libraries, ids) {
  const availableIds = new Set(libraries.map(library => library.id));
  if (Array.isArray(ids)) {
    if (!ids.length) return [];
    const valid = [...new Set(ids.filter(id => availableIds.has(id)))];
    if (valid.length) return valid;
  }
  return defaultLibraryIds.filter(id => availableIds.has(id));
}

export function selectedLibraryIds(generation, ids) {
  return selectedIds(getEventLibraries(generation), ids);
}

export function resolveEventGeneration(generation, ids) {
  const { eventLibraries, ...resolved } = generation;
  const libraries = getEventLibraries(generation);
  const selected = new Set(selectedIds(libraries, ids));
  return {
    ...structuredClone(resolved),
    eventWords: libraries.filter(library => selected.has(library.id)).flatMap(library => library.words),
  };
}
