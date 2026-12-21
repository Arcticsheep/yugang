import { createBiliDutyAdapter } from './bili-duty.js';
import { createTiebaDutyAdapter } from './tieba-duty.js';
import { createWhaleAdapter } from './whale.js';
import { createQQAdapter } from './qq.js';
import { createPhoneAdapter } from './phone.js';

export function createAdapters({ dshHome, audit, getState, probe, snowlumaDir }) {
  return [
    createWhaleAdapter({ dshHome }),
    createBiliDutyAdapter({ dshHome, audit }),
    createTiebaDutyAdapter({ dshHome, audit }),
    createQQAdapter({ dshHome, getState, probe, snowlumaDir }),
    createPhoneAdapter()
  ];
}
