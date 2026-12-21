const ID = 'phone';

export function createPhoneAdapter() {
  return {
    id: ID,
    name: 'DSH Go',
    kind: 'phone',
    toggleable: false,
    description: '手机本机引擎：设闹钟、计时器、日历提醒（固定意图白名单）',

    async status() {
      return {
        id: ID,
        name: this.name,
        kind: this.kind,
        installed: false,
        enabled: false,
        state: 'missing',
        statusText: '未接入',
        detail: '手机操控只对 DSH Go 本机引擎开放；远程连电脑时点不了手机屏幕',
        lastActivity: null,
        metrics: [{ label: '能力', value: '闹钟 / 计时器 / 日历' }],
        capabilities: { toggle: false, rules: false },
        facts: { planned: true }
      };
    }
  };
}
