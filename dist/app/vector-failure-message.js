const messages = Object.freeze({
  cancelled: '',
  stale: '资料或配置已变化，未完成部分保留。',
  timeout: '处理超时，已完成部分保留。',
  storage: '向量缓存未能读取或保存，请稍后重试。',
  authentication: '接口认证未通过，请检查密钥和访问权限。',
  endpoint: '接口或模型未找到，请检查地址和模型。',
  rate_limit: '接口请求过于频繁，请稍后重试。',
  configuration: '请检查任务 API 中的向量连接、密钥和模型配置。',
  task_preset_missing: '向量任务选择的 API 方案不存在，请在任务 API 中重新选择。',
  capability: '所选方案的接口能力与向量任务不匹配。',
  cors_network: '网络连接失败，请检查地址、网络或浏览器跨域限制。',
  mapping: '向量接口返回的格式、映射或数值不符合要求。',
  request: '向量请求超出本地大小或数量限制，未截断内容。',
  http: '向量接口返回错误，请检查服务状态后重试。',
  transport: '向量请求失败，请检查连接后重试。',
});

// Never expose a service's raw error text or an unrecognized error code.
export function vectorFailureMessage(code) {
  return Object.hasOwn(messages, code) ? messages[code] : '记忆尚未处理完成，请在任务 API 中测试向量连接。';
}
