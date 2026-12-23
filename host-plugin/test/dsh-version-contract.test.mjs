import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const targets = [
  { label: '0.2.2-rc.3', env: 'DSH_022_STAGE', version: '0.2.2-rc.3' },
  { label: '0.3.0-rc.4', env: 'DSH_030_STAGE', version: '0.3.0-rc.4' },
]

for (const target of targets) {
  test(`DSH ${target.label} exposes Session, command, credential and M0-B interaction contracts`, async t => {
    const root = process.env[target.env]
    if (!root) return t.skip(`set ${target.env} to the DSH stage root`)
    const manifest = JSON.parse(await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'))
    assert.equal(manifest.version, target.version)
    const sessionSource = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/src/index.ts'), 'utf8')
    const sessionTypes = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/src/types.ts'), 'utf8')
    const commandSource = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-commands/src/index.ts'), 'utf8')
    const credentialSource = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-credentials/src/index.ts'), 'utf8')
    const questionSource = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-user-questions/src/index.ts'), 'utf8')
    const questionTypes = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-user-questions/src/types.ts'), 'utf8')
    const approvalSource = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-user-approval/src/index.ts'), 'utf8')
    const approvalTypes = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-user-approval/src/types.ts'), 'utf8')
    const terminalSource = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-api-terminal-controller/src/index.ts'), 'utf8')
    const terminalTypes = await readFile(resolve(root, 'node_modules/@deepseek-ai/dsh-api-terminal-controller/src/types.ts'), 'utf8')
    for (const method of ['resolveAgent(', "@Remote('list')", "@Remote('create')", "@Remote('prompt')", 'events(request:', 'cancel(request:']) {
      assert.ok(sessionSource.includes(method), `missing session contract: ${method}`)
    }
    assert.match(sessionTypes, /interface SessionCreateRequest[\s\S]{0,500}readonly cwd\?: string/)
    assert.match(sessionTypes, /interface SessionCreateRequest[\s\S]{0,700}readonly agentPreset\?: string/)
    assert.match(commandSource, /@Remote\s+list\(agent: Agent\)/)
    assert.match(commandSource, /@Remote\s+async execute\([\s\S]{0,250}line: string/)
    assert.match(sessionSource, /follow\(request: SessionFollowRequest, signal: AbortSignal\): AsyncIterable<SessionFollowFrame>/)
    assert.match(sessionTypes, /type SessionFollowFrame =\s*\| \{\s*readonly type: 'snapshot'\s*readonly header: SessionWireHeader\s*readonly cursor: number/)
    assert.match(credentialSource, /abstract readRecord\(key: CredentialKey\)/)
    assert.match(credentialSource, /abstract modifyRecord\([\s\S]{0,240}mutate:/)
    assert.match(questionSource, /answer\(agent: Agent, callId: ToolCallId, answer: AskUserQuestionAnswer\): boolean/)
    assert.match(questionTypes, /'user-questions\/request'\([\s\S]{0,350}next: \(\) => Promise<AskUserQuestionAnswer>/)
    assert.match(approvalSource, /async request\(req: ApprovalRequest\): Promise<ApprovalOutcome>/)
    assert.match(approvalTypes, /'approval\/request'\([\s\S]{0,300}next: \(\) => Promise<ApprovalOutcome>/)
    for (const method of ['environment(', 'shells(', 'list(', 'create(', 'attach(', 'rename(', 'close(']) {
      assert.ok(terminalSource.includes(method), `missing terminal contract: ${method}`)
    }
    assert.match(terminalSource, /this\.ctx\.invocation/)
    assert.match(terminalTypes, /export type TerminalFrame =/)
    assert.match(terminalTypes, /export type TerminalInput =/)

    const [sessionRuntime, commandRuntime, credentialRuntime, questionRuntime, approvalRuntime, terminalRuntime] = await Promise.all([
      import(pathToFileURL(resolve(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js'))),
      import(pathToFileURL(resolve(root, 'node_modules/@deepseek-ai/dsh-commands/lib/index.js'))),
      import(pathToFileURL(resolve(root, 'node_modules/@deepseek-ai/dsh-credentials/lib/index.js'))),
      import(pathToFileURL(resolve(root, 'node_modules/@deepseek-ai/dsh-user-questions/lib/index.js'))),
      import(pathToFileURL(resolve(root, 'node_modules/@deepseek-ai/dsh-user-approval/lib/index.js'))),
      import(pathToFileURL(resolve(root, 'node_modules/@deepseek-ai/dsh-api-terminal-controller/lib/index.js'))),
    ])
    for (const method of ['resolveAgent', 'list', 'create', 'prompt', 'events', 'cancel', 'follow']) {
      assert.equal(typeof sessionRuntime.SessionController.prototype[method], 'function', `runtime lacks sessionController.${method}`)
    }
    assert.equal(typeof commandRuntime.CommandRuntime.prototype.list, 'function')
    assert.equal(typeof commandRuntime.CommandRuntime.prototype.execute, 'function')
    assert.equal(typeof credentialRuntime.credentialKey, 'function')
    assert.equal(credentialRuntime.credentialKey('dsh-native-bridge', 'pairing'), 'dsh-native-bridge/pairing')
    assert.equal(typeof questionRuntime.UserQuestionService.prototype.answer, 'function')
    assert.equal(typeof approvalRuntime.ApprovalService.prototype.request, 'function')
    for (const method of ['environment', 'shells', 'list', 'create', 'attach', 'rename', 'close']) {
      assert.equal(typeof terminalRuntime.TerminalController.prototype[method], 'function', `runtime lacks terminalController.${method}`)
    }
  })
}
