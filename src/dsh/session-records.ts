// The concrete store and its record writer moved out of the session contract in DSH 0.2.3.
import * as contract from '@deepseek-ai/dsh-session'
import type { PluginRecordMap, PluginRecordType, Session, SessionSeq } from '@deepseek-ai/dsh-session'

export const separateSessionStore = !('Session' in contract)
const storePackage = '@deepseek-ai/dsh-session-store'
const store = separateSessionStore ? await import(storePackage) : contract

export const appendPluginRecord: <K extends Extract<keyof PluginRecordMap, PluginRecordType>>(
  session: Session, type: K, data: NoInfer<PluginRecordMap[K]>,
) => SessionSeq = store.appendPluginRecord
