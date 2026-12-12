import { DEFAULT_EVENT_WORDS } from './default-event-words.js';
import { summaryPromptDefault } from './summary-prompts.js';

const agreement = DEFAULT_EVENT_WORDS.find(word => word.name === '约定');
const contest = '第一届机甲人才选拔赛';
const story = '陆川驾驶名为“潮汐”的机甲参加第一届机甲人才选拔赛。赛前，机甲的散热器发生故障，沈宁提供备用芯片，与陆川一起完成抢修。两人约好，如果陆川夺冠，就一起去海边庆祝。最终陆川获得冠军，并被授予“制造大师”称号。';
const details = ['潮汐','机甲',contest,'比赛','散热器','故障','备用芯片','抢修','海边','冠军','制造大师'];
const aliases = [{parentDetail:contest, aliases:['机甲选拔赛','选拔赛']}];
const comparison = `### 示例二：依据事实概括情节

事件摘要一：沈宁答应下周陪陆川去看展，他听后不再追问。
{"detailKeywords":["看展"]}

事件摘要二：沈宁答应下周陪陆川去看展，心里却已经决定不去，只想用这句承诺让他停止追问。
{"detailKeywords":["看展","撒谎"]}

第一条摘要仅记录了沈宁的承诺，第二条摘要明确交代了她答应时的真实想法，因此可以进一步概括为「撒谎」。`;
const intro = '以下示例只演示选词，不属于待处理资料。实际输出格式以本次任务的格式要求为准。';

// Project the approved examples onto the fields this pass actually generates.
export function indexExamples(stage, settings = {}) {
  const overrides = settings?.promptOverrides ?? {};
  const custom = key => Object.hasOwn(overrides,key) && overrides[key] !== summaryPromptDefault(key);
  if (stage === 'aliases') {
    if (custom('aliasesRules')) return '';
    return [intro, '已选细节词：' + contest, JSON.stringify({detailAliases:aliases})].join('\n');
  }
  const prefix = {fast:'fast', qualityIndexes:'quality', enhancedKeywords:'enhanced'}[stage];
  if (!prefix || custom(prefix+'DetailRules')) return '';
  const words = (settings?.eventWords ?? []).filter(word => word.enabled !== false);
  const showEvent = !custom(prefix+'EventRules') && words.some(word =>
    word.name === agreement.name && word.definition === agreement.definition)
    && !words.some(word => word.name === '比赛');
  const showAliases = stage !== 'enhancedKeywords' && !custom(prefix+'AliasRules');
  const result = {
    ...(showEvent ? {eventKeywords:[agreement.name]} : {}),
    detailKeywords:details,
    ...(showAliases ? {detailAliases:aliases} : {}),
  };
  const heading = showEvent && showAliases ? '为一段经历建立完整索引' : '为一段经历选词';
  return [intro, '### 示例一：'+heading, '事件摘要：'+story, JSON.stringify(result), comparison].join('\n\n');
}
