// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { setImmediate } from 'node:timers/promises'
import { VirtualClock } from '../replay/clock'

export class PiClock extends VirtualClock {
  async advance(until: number) {
    // Drain native async iterators and Pi listeners between virtual jobs.
    while (this.stepUntil(until)) await setImmediate()
  }
}
