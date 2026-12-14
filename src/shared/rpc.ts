import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { parseAccountCommand, parseRef, parseSessionAccount, parseSessionId, parseSubagentPoolStatus, parseWriteResult } from './accounts.ts'
import { parseAnalyticsExport, parseAnalyticsQuery, parseAnalyticsReport } from './analytics.ts'
import { parseConnectionProbeInput, parseGoModelCatalog, parseProbeEndpointResult } from './models.ts'
import { parseGoUsage } from './usage.ts'

// Typert uses the schema to validate arguments. Clients explicitly decode the
// results they consume so that internal Host fields are never re-encoded here.
function strictCodec<T>(name: string, parse: (value: unknown) => T) {
  return { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#' + name, schema: { parse }, create: () => ({ parse }) }
}

const catalogCodec = strictCodec('GoModelCatalog', parseGoModelCatalog)
const probeInputCodec = strictCodec('ConnectionProbeInput', parseConnectionProbeInput)
const probeResultCodec = strictCodec('ProbeEndpointResult', parseProbeEndpointResult)

export const modelsRemote: TypertRemoteContribution = {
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
const sessionAccountCodec = strictCodec('SessionAccount', parseSessionAccount)
const sessionParameter = { name: 'sessionId', wire: 'sessionId', source: 'json' as const, codec: sessionIdCodec }

const commandCodec = strictCodec('AccountCommand', parseAccountCommand)
const resultCodec = strictCodec('AccountCommandResult', parseWriteResult)
const subagentPoolCodec = strictCodec('SubagentPoolStatus', parseSubagentPoolStatus)

export const accountsRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go', descriptors: [{ id: 'dsh-opencode-go#opencodeGoAccounts/execute',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'execute', invocation: { kind: 'direct' },
    parameters: [{ name: 'command', wire: 'command', source: 'json', codec: commandCodec }], result: resultCodec }, {
    id: 'dsh-opencode-go#opencodeGoAccounts/readSubagentPool',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'readSubagentPool', invocation: { kind: 'direct' },
    parameters: [], result: subagentPoolCodec,
  }, {
    id: 'dsh-opencode-go#opencodeGoAccounts/readSession',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'readSession', invocation: { kind: 'direct' },
    parameters: [sessionParameter], result: sessionAccountCodec,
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
const exportCodec = strictCodec('AnalyticsExport', parseAnalyticsExport)

export const analyticsRemote: TypertRemoteContribution = {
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
  }, {
    id: 'dsh-opencode-go#opencodeGoAnalytics/exportCsv',
    service: 'opencodeGoAnalytics', namespace: 'opencodeGoAnalytics', method: 'exportCsv',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'query', wire: 'query', source: 'json', codec: queryCodec }],
    cancellation: { parameter: 'signal' }, result: exportCodec,
  }],
}

export const goRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [...usageRemote.descriptors, ...modelsRemote.descriptors, ...accountsRemote.descriptors, ...analyticsRemote.descriptors],
}
