import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { parseAccountCommand, parseRef, parseSessionAccount, parseSessionId, parseAccountPoolStatus, parseWriteResult } from './accounts.ts'
import { parseAnalyticsQuery, parseAnalyticsReport } from './analytics.ts'
import { parseConnectionProbeInput, parseGoModelCatalog, parseProbeEndpointResult } from './models.ts'
import { parseSessionUsageId, parseSessionUsageReport } from './session-usage.ts'
import { parseGoUsage } from './usage.ts'
import { parseGoCompactionPolicySnapshot, parseSetModelCompactionRatioInput } from './compaction.ts'

// Typert validates arguments with schema.parse and unary results with decode.
function strictCodec<T>(name: string, parse: (value: unknown) => T) {
  return { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#' + name, schema: { parse }, create: () => ({ parse }), decode: parse }
}

const catalogCodec = strictCodec('GoModelCatalog', parseGoModelCatalog)
const probeInputCodec = strictCodec('ConnectionProbeInput', parseConnectionProbeInput)
const probeResultCodec = strictCodec('ProbeEndpointResult', parseProbeEndpointResult)
const compactionPolicyCodec = strictCodec('GoCompactionPolicySnapshot', parseGoCompactionPolicySnapshot)
const compactionRatioInputCodec = strictCodec('SetModelCompactionRatioInput', parseSetModelCompactionRatioInput)

const modelsRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [{ id: 'dsh-opencode-go#opencodeGoModels/read', service: 'opencodeGoModels',
    namespace: 'opencodeGoModels', method: 'read', invocation: { kind: 'direct' }, parameters: [], result: catalogCodec },
  { id: 'dsh-opencode-go#opencodeGoModels/probe', service: 'opencodeGoModels',
    namespace: 'opencodeGoModels', method: 'probe', invocation: { kind: 'direct' },
    parameters: [{ name: 'input', wire: 'input', source: 'json', codec: probeInputCodec }], result: probeResultCodec }],
}

const usageCodec = strictCodec('GoUsage', parseGoUsage)
const refCodec = strictCodec('AccountRef', parseRef)

export const usageRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [{
    id: 'dsh-opencode-go#opencodeGoUsage/read',
    service: 'opencodeGoUsage', namespace: 'opencodeGoUsage', method: 'read',
    invocation: { kind: 'direct' }, parameters: [],
    result: usageCodec,
  }, {
    id: 'dsh-opencode-go#opencodeGoUsage/readAccount',
    service: 'opencodeGoUsage', namespace: 'opencodeGoUsage', method: 'readAccount',
    invocation: { kind: 'direct' }, parameters: [{ name: 'ref', wire: 'ref', source: 'json', codec: refCodec }],
    result: usageCodec,
  }],
}

const sessionIdCodec = strictCodec('SessionId', parseSessionId)
export const sessionAccountCodec = strictCodec('SessionAccount', parseSessionAccount)
const sessionParameter = { name: 'sessionId', wire: 'sessionId', source: 'json' as const, codec: sessionIdCodec }

const commandCodec = strictCodec('AccountCommand', parseAccountCommand)
const resultCodec = strictCodec('AccountCommandResult', parseWriteResult)
const accountPoolCodec = strictCodec('AccountPoolStatus', parseAccountPoolStatus)

const accountsRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go', descriptors: [{ id: 'dsh-opencode-go#opencodeGoAccounts/execute',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'execute', invocation: { kind: 'direct' },
    parameters: [{ name: 'command', wire: 'command', source: 'json', codec: commandCodec }], result: resultCodec }, {
    id: 'dsh-opencode-go#opencodeGoAccounts/readPool',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'readPool', invocation: { kind: 'direct' },
    parameters: [], result: accountPoolCodec,
  }, {
    id: 'dsh-opencode-go#opencodeGoAccounts/followSession',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'followSession', mode: 'stream',
    invocation: { kind: 'direct' }, parameters: [sessionParameter], cancellation: { parameter: 'signal' }, result: sessionAccountCodec,
  }, {
    id: 'dsh-opencode-go#opencodeGoAccounts/selectSession',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'selectSession', invocation: { kind: 'direct' },
    parameters: [sessionParameter, { name: 'ref', wire: 'ref', source: 'json', codec: refCodec }], result: sessionAccountCodec,
  }],
}

const queryCodec = strictCodec('AnalyticsQuery', parseAnalyticsQuery)
const reportCodec = strictCodec('AnalyticsReport', parseAnalyticsReport)

const analyticsRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [{
    id: 'dsh-opencode-go#opencodeGoAnalytics/read',
    service: 'opencodeGoAnalytics',
    namespace: 'opencodeGoAnalytics',
    method: 'read',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'query', wire: 'query', source: 'json', codec: queryCodec }],
    cancellation: { parameter: 'signal' },
    result: reportCodec,
  }],
}

export const sessionUsageRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [{
    id: 'dsh-opencode-go#opencodeGoSessionUsage/read',
    service: 'opencodeGoSessionUsage',
    namespace: 'opencodeGoSessionUsage',
    method: 'read',
    invocation: { kind: 'direct' },
    parameters: [{ ...sessionParameter, codec: strictCodec('SessionUsageId', parseSessionUsageId) }],
    result: strictCodec('SessionUsageReport', parseSessionUsageReport),
  }, {
    id: 'dsh-opencode-go#opencodeGoSessionUsage/changes',
    service: 'opencodeGoSessionUsage', namespace: 'opencodeGoSessionUsage', method: 'changes', mode: 'stream',
    invocation: { kind: 'direct' }, cancellation: { parameter: 'signal' },
    parameters: [{ ...sessionParameter, codec: strictCodec('SessionUsageId', parseSessionUsageId) }],
    result: strictCodec('SessionUsageId', parseSessionUsageId),
  }],
}

const compactionRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [{
    id: 'dsh-opencode-go#opencodeGoCompaction/read',
    service: 'opencodeGoCompaction', namespace: 'opencodeGoCompaction', method: 'read',
    invocation: { kind: 'direct' }, parameters: [], result: compactionPolicyCodec,
  }, {
    id: 'dsh-opencode-go#opencodeGoCompaction/setRatio',
    service: 'opencodeGoCompaction', namespace: 'opencodeGoCompaction', method: 'setRatio',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'input', wire: 'input', source: 'json', codec: compactionRatioInputCodec }],
    result: compactionPolicyCodec,
  }],
}

export const goRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [...usageRemote.descriptors, ...modelsRemote.descriptors, ...accountsRemote.descriptors, ...analyticsRemote.descriptors,
    ...sessionUsageRemote.descriptors, ...compactionRemote.descriptors],
}
