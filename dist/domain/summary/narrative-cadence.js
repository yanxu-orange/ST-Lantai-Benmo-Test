import {positionedSummarySnapshot} from './source-positions.js';

const kinds = ['self', 'outline'];
export const narrativeEvery = preferences => preferences.narrativeEvery ?? 1;
export const eventNarrativeKinds = preferences => kinds.filter(kind => (preferences[kind].autoSource ?? 'event') === 'event');

export function resetNarrativeCadence(summary) {
  return {...summary, narrativeCadenceStart:summary.progress.nextBatchOrdinal};
}

export function autoNarrativeCadence(summary, batch, activeKinds) {
  const every = narrativeEvery(summary.preferences);
  if(every === 1 || !activeKinds.length) return {};

  // Walk the last group backwards, stopping at the first incompatible batch.
  // The first batch after a completed group starts again at index one.
  const previous = [];
  let expectedIndex = null;
  let nextStart = batch.actualRange.start;
  for(let i = summary.batches.length - 1; i >= 0; i--) {
    const candidate = summary.batches[i];
    if(candidate.sourceType !== 'auto') continue;
    const marker = candidate.narrativeCadence;
    if(candidate.ordinal < (summary.narrativeCadenceStart ?? 1) || marker?.every !== every ||
      marker.index === every || (expectedIndex !== null && marker.index !== expectedIndex) ||
      activeKinds.length !== marker.kinds.length || activeKinds.some(kind => !marker.kinds.includes(kind))) break;
    const source = positionedSummarySnapshot(candidate, summary);
    if(!source || source.actualRange.end !== nextStart - 1) break;
    previous.push({source, marker});
    if(marker.index === 1) break;
    expectedIndex = marker.index - 1;
    nextStart = source.actualRange.start;
  }
  if(previous.at(-1)?.marker.index !== 1) previous.length = 0;
  const cadence = {every, index:previous.length + 1, kinds:activeKinds};
  if(cadence.index !== every) return {cadence};

  const sentFloors = previous.reverse().flatMap(({source}) => source.sentFloors);
  return {cadence, continuation:{
    startFloor:previous[0].source.actualRange.start,
    endFloor:batch.actualRange.end,
    sentFloors:[...sentFloors, ...batch.sourceSnapshot.sentFloors],
    cadenceKinds:activeKinds,
  }};
}
