// The fixtures the app-tool suites share: a store with a few statuses, so a status name can be resolved.
import type { StoreData } from '../../../shared/types'
import { emptyStore } from '../../store/reducers'

export function dataWithStatuses(): StoreData {
  return {
    ...emptyStore(),
    statuses: [
      { id: 'st-1', name: 'Working', color: '#2255ff' },
      { id: 'st-2', name: 'Waiting for me', color: '#ffaa00' },
      { id: 'st-3', name: 'Review', color: '#22aa44' }
    ]
  }
}
