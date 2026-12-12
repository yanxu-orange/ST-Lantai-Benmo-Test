// Built-in vocabulary from 关键词提示词修订稿. Preserve existing IDs across reordering.
// Applied only to new settings and explicit library resets.
export const DEFAULT_EVENT_WORDS = Object.freeze([
  {
    "name": "初遇",
    "definition": "这段经历记录了两人第一次正式见面。",
    "id": "default-1",
    "enabled": true
  },
  {
    "name": "重逢",
    "definition": "人物在久别或一次有特殊意义的分别后，再次见面或恢复直接联系。",
    "id": "default-2",
    "enabled": true
  },
  {
    "name": "吵架",
    "definition": "双方发生明显的言语冲突。",
    "id": "default-8",
    "enabled": true
  },
  {
    "name": "和好",
    "definition": "人物在争吵、冷战或关系破裂后，为求和做具体准备、尝试和解或实际和好。求和未成功也可选用。",
    "id": "default-9",
    "enabled": true
  },
  {
    "name": "告别",
    "definition": "人物因即将离开、分别或结束一段共同经历，特意向对方道别。",
    "id": "default-15",
    "enabled": true
  },
  {
    "name": "拜访",
    "definition": "人物专程前往他人的住处、工作地点等地与其会面。已经动身即可选用。",
    "id": "default-17",
    "enabled": true
  },
  {
    "name": "探望",
    "definition": "人物出于关心，专程去看望某人、了解对方的近况。已经动身即可选用。",
    "id": "default-18",
    "enabled": true
  },
  {
    "name": "庆祝",
    "definition": "人物为喜事或值得纪念的事筹办或举行庆祝活动。已经着手筹办、后来取消也可选用。",
    "id": "default-21",
    "enabled": true
  },
  {
    "name": "坦白",
    "definition": "人物主动向他人说出自己先前隐瞒的重要事实、责任、身份、感情或过往。",
    "id": "default-25",
    "enabled": true
  },
  {
    "name": "真相",
    "definition": "人物弄清了此前未知、被隐瞒或被误解的重要事实。",
    "id": "default-44",
    "enabled": true
  },
  {
    "name": "拆穿",
    "definition": "人物识破了他人的谎言、借口或伪装，并用言语或行动将其点破。",
    "id": "default-45",
    "enabled": true
  },
  {
    "name": "误会",
    "definition": "① 产生误会。人物误解了他人的言行、意图或事情的原委，并因此作出判断或采取行动。② 澄清误会。人物针对已有误会作出解释、出示证据，或自行弄清实情。解释未被接受也可选用。",
    "id": "default-46",
    "enabled": true
  },
  {
    "name": "约定",
    "definition": "人物就今后要做的事达成一致，包括商定安排、接受对方的承诺，或明确答应对方的请求。",
    "id": "default-27",
    "enabled": true
  },
  {
    "name": "调查",
    "definition": "人物为查明或核实某件事，主动查找资料、询问他人、追踪线索或搜集证据。",
    "id": "default-28",
    "enabled": true
  },
  {
    "name": "筹备",
    "definition": "人物为一项具体活动或任务着手安排人员、物资、场地等事宜。",
    "id": "default-29",
    "enabled": true
  },
  {
    "name": "照顾",
    "definition": "人物持续照料生病、受伤、虚弱或需要帮助的人，例如喂药、守夜或留意身体状况。",
    "id": "default-36",
    "enabled": true
  },
  {
    "name": "就医",
    "definition": "人物为一次具体的就诊、检查或治疗进行预约、做直接准备，或实际接受诊疗。",
    "id": "default-37",
    "enabled": true
  },
  {
    "name": "失踪",
    "definition": "人物下落不明，其他人无法确认其去向。",
    "id": "default-42",
    "enabled": true
  },
  {
    "name": "获救",
    "definition": "人物已从危险、受困或受人控制的处境中成功脱身，或被他人救出。",
    "id": "default-43",
    "enabled": true
  },
  {
    "name": "约会",
    "definition": "围绕一次具体约会所做的安排或实际赴约的经过。",
    "id": "default-3",
    "enabled": true
  },
  {
    "name": "告白",
    "definition": "围绕一次具体告白所做的准备、尝试或爱意表达。对方拒绝也可选用。",
    "id": "default-4",
    "enabled": true
  },
  {
    "name": "初吻",
    "definition": "两人之间的第一次接吻，或故事明确写到的某个人的初吻。",
    "id": "default-5",
    "enabled": true
  },
  {
    "name": "确立关系",
    "definition": "双方明确同意开始交往。",
    "id": "default-6",
    "enabled": true
  },
  {
    "name": "见家长",
    "definition": "双方以恋爱对象的身份去见其中一方或双方的父母、长辈。",
    "id": "default-47",
    "enabled": true
  },
  {
    "name": "分手",
    "definition": "一方明确提出分手，或双方结束恋爱关系。",
    "id": "default-10",
    "enabled": true
  },
  {
    "name": "复合",
    "definition": "恋爱关系结束后，一方明确提出复合，双方尝试复合，或已经重新在一起。",
    "id": "default-7",
    "enabled": true
  },
  {
    "name": "求婚",
    "definition": "为一次具体求婚做准备，或向对方提出结婚请求。",
    "id": "default-11",
    "enabled": true
  },
  {
    "name": "订婚",
    "definition": "为已经商定的订婚做具体筹备，或正式订立婚约。",
    "id": "default-12",
    "enabled": true
  },
  {
    "name": "结婚",
    "definition": "两人为登记结婚或举办婚礼做具体准备，或实际登记、举行婚礼。",
    "id": "default-13",
    "enabled": true
  },
  {
    "name": "离婚",
    "definition": "一方明确提出离婚，双方就离婚作具体协商，或正式解除婚姻关系。",
    "id": "default-14",
    "enabled": true
  },
  {
    "name": "穿越",
    "definition": "人物实际从一个时代或世界来到另一个时代或世界。后来的回忆若具体重述了那次穿越，也可选用。",
    "id": "default-48",
    "enabled": false
  }
].map(item => Object.freeze(item)));

export function createDefaultEventWords() {
  return DEFAULT_EVENT_WORDS.map(({ id, name, definition, enabled }) => ({ id, name, definition, enabled }));
}
