export function mountMemoryTagFold(container, expandedIds = new Set()) {
  const document = container?.ownerDocument;
  const window = document?.defaultView;
  if (!window?.getComputedStyle || !container.querySelectorAll) return () => {};

  const rows = Array.from(container.querySelectorAll('.lt-memory-keywords'), row => {
    const tags = Array.from(row.children);
    const toggle = document.createElement('button');
    const id = row.dataset.keywordMemoryId ?? row;
    toggle.type = 'button';
    toggle.className = 'ui-button ui-button--tertiary lt-memory-keyword-toggle';
    toggle.hidden = true;
    if (tags.length) row.append(toggle);
    return {row, tags, toggle, id};
  }).filter(entry => entry.tags.length > 0);
  if (!rows.length) return () => {};

  function fit(entries) {
    // Batch layout reads across the visible cards after restoring intrinsic tag widths.
    for (const {row, tags, toggle} of entries) {
      row.dataset.keywordsFolded = 'measure';
      for (const tag of tags) tag.hidden = false;
      toggle.hidden = false;
      toggle.textContent = `+${tags.length} ⌄`;
    }

    let measurements = entries.map(entry => {
      const style = window.getComputedStyle(entry.row);
      const width = entry.row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const gap = parseFloat(style.columnGap) || 0;
      const sums = [0];
      for (const tag of entry.tags) sums.push(sums.at(-1) + tag.getBoundingClientRect().width + gap);
      return {entry, width, sums, gap};
    }).filter(({entry, width, sums, gap}) => {
      if (width > 0 && sums.at(-1) - gap > width) return true;
      entry.row.dataset.keywordsFolded = '';
      entry.toggle.hidden = true;
      return false;
    });

    // Tabular digits make the measured button width reusable until the digit count changes.
    while (measurements.length) {
      const next = measurements.map(({entry, width, sums}) => {
        const buttonWidth = entry.toggle.getBoundingClientRect().width;
        let visible = entry.tags.length - 1;
        while (visible > 0 && sums[visible] + buttonWidth > width) visible--;
        return {visible, count: entry.tags.length - visible};
      });
      measurements = measurements.filter(({entry}, index) => {
        const {row, tags, toggle, id} = entry;
        const {visible, count} = next[index];
        const label = `+${count} ⌄`;
        if (!expandedIds.has(id) && label.length !== toggle.textContent.length) {
          toggle.textContent = label;
          return true;
        }
        const expanded = expandedIds.has(id);
        if (expanded) row.removeAttribute('data-keywords-folded');
        else row.dataset.keywordsFolded = '';
        for (let i = visible; i < tags.length; i++) tags[i].hidden = !expanded;
        toggle.textContent = expanded ? '收起 ⌃' : label;
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', expanded ? '收起关键词' : `展开其余 ${count} 个关键词`);
        return false;
      });
    }
  }

  const callbacks = rows.map(entry => {
    const click = () => {
      if (expandedIds.has(entry.id)) expandedIds.delete(entry.id);
      else expandedIds.add(entry.id);
      fit([entry]);
    };
    entry.toggle.addEventListener('click', click);
    return click;
  });

  let frame = null;
  function scheduleFit() {
    if (frame !== null) return;
    frame = window.requestAnimationFrame(() => {
      frame = null;
      fit(rows);
    });
  }

  const widths = new WeakMap();
  const observer = window.ResizeObserver ? new window.ResizeObserver(entries => {
    for (const {target, contentRect} of entries) {
      if (contentRect.width === widths.get(target)) continue;
      widths.set(target, contentRect.width);
      scheduleFit();
    }
  }) : null;
  for (const {row} of rows) observer?.observe(row);
  if (!observer) window.addEventListener('resize', scheduleFit);
  document.fonts?.addEventListener?.('loadingdone', scheduleFit);
  fit(rows);

  return () => {
    observer?.disconnect();
    if (!observer) window.removeEventListener('resize', scheduleFit);
    document.fonts?.removeEventListener?.('loadingdone', scheduleFit);
    if (frame !== null) window.cancelAnimationFrame(frame);
    rows.forEach(({row, tags, toggle}, index) => {
      toggle.removeEventListener('click', callbacks[index]);
      toggle.remove();
      row.removeAttribute('data-keywords-folded');
      for (const tag of tags) tag.hidden = false;
    });
  };
}
