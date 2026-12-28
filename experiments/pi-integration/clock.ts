// SPDX-License-Identifier: MIT
import { setImmediate } from 'node:timers/promises'
import { VirtualClock } from '../replay/clock'

export class PiClock extends VirtualClock {
  async advance(until: number) {
    // Drain native async iterators and Pi listeners between virtual jobs.
    while (this.stepUntil(until)) await setImmediate()
  }
}
