// Compare spellings without changing the stored or displayed text.
export function detailAliasKey(value) {
  return value.normalize('NFKC').toLowerCase().replace(/ /g, '');
}

export function isValidDetailAlias(parent, alias) {
  if (typeof parent !== 'string' || typeof alias !== 'string'
    || !/^[\p{Script=Han}A-Za-z0-9 ]+$/u.test(alias)
    || /(?<![A-Za-z0-9]) | (?![A-Za-z0-9])/u.test(alias)) return false;
  const source = detailAliasKey(parent), key = detailAliasKey(alias);
  if (key === source) return false;
  // Each matched character can be used only once, in the parent's order.
  let offset = 0;
  for (const char of key) {
    const index = source.indexOf(char, offset);
    if (index < 0) return false;
    offset = index + char.length;
  }
  return true;
}
