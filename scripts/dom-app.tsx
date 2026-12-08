/* Client interaction smoke: drives the real React App in jsdom through the
 * exact user flows from the task. Run via `npm run smoke:dom` (the jsdom
 * environment is installed by scripts/dom-env.cjs via node --require). */
import { createRoot } from 'react-dom/client'
import React from 'react'
import { App } from '../src/App'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

let failures = 0
let checks = 0
function check(name: string, cond: boolean, detail = ''): void {
  checks += 1
  if (cond) console.log(`  PASS  ${name}`)
  else {
    failures += 1
    console.error(`  FAIL  ${name}${detail ? `  -> ${detail}` : ''}`)
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 30_000, label = 'condition'): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true
    await sleep(150)
  }
  console.error(`  (timeout waiting for ${label})`)
  return false
}

const bodyText = (): string => document.body.textContent ?? ''
const allButtons = (): HTMLButtonElement[] => Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
function findButton(match: (button: HTMLButtonElement) => boolean): HTMLButtonElement | undefined {
  return allButtons().find((button) => match(button))
}
function clickButtonContaining(...parts: string[]): HTMLButtonElement | undefined {
  const button = findButton((candidate) => {
    const text = candidate.textContent ?? ''
    return parts.every((part) => text.includes(part)) && !candidate.disabled
  })
  if (button) button.click()
  return button
}
const recordCards = (): number => document.querySelectorAll('.record-card').length
const progressHeadline = (): string => document.querySelector('.progress-headline span')?.textContent ?? ''

async function main(): Promise<void> {
  const container = document.getElementById('root')
  if (!container) throw new Error('#root missing from jsdom document')
  const root = createRoot(container)
  root.render(<App />)
  await sleep(600)

  console.log('\n[DOM-1] Initial render and seeded history')
  check('seed RUN-0248 record card visible', bodyText().includes('RUN-0248'))
  check('initial consistency checklist 3/3', bodyText().includes('3/3 项一致'))
  check('initial restore inherits S0,S1 (33%)', bodyText().includes('33%') && bodyText().includes('S0'))
  check('seven nav areas rendered', ['训练拓扑', '分片检查点', '迁移调度', '恢复验证', '参数复验', '策略对比', '运行记录']
    .every((label) => bodyText().includes(label)))
  check('comparison verdict rendered', bodyText().includes('总字节一致') && bodyText().includes('324 GB = 324 GB'))
  check('one record card at start', recordCards() === 1, `cards=${recordCards()}`)

  console.log('\n[DOM-2] Run the default lab schedule (inherited B-01 boundary)')
  const runButton = clickButtonContaining('运行调度')
  check('scheduler 运行调度 button clicked', Boolean(runButton))
  const firstRecord = await waitFor(() => bodyText().includes('RUN-0249'), 30_000, 'RUN-0249 appended')
  check('first live run appends RUN-0249', firstRecord)
  await sleep(400)
  check('record cards now 2 (seed + RUN-0249)', recordCards() === 2, `cards=${recordCards()}`)
  const card249 = Array.from(document.querySelectorAll('.record-card')).find((card) => card.textContent?.includes('RUN-0249'))
  check('RUN-0249 marked completed', card249?.querySelector('.record-status')?.textContent?.includes('已完成') ?? false)
  check('overall progress reaches 100.0%', progressHeadline().includes('100.0%'), progressHeadline())
  check('scheduler shows COMPLETED tag', bodyText().includes('COMPLETED'))

  console.log('\n[DOM-3] Fresh run: pause freezes accumulation, resume completes')
  const againButton = clickButtonContaining('再次运行调度')
  check('再次运行调度 starts a fresh run', Boolean(againButton))
  // Wait until bytes actually move in B-01 (past freeze/queue).
  const moving = await waitFor(() => document.querySelector('tr.row-transferring') !== null, 8_000, 'transferring row')
  check('batch row enters transferring state', moving)
  const progressBeforePause = progressHeadline()
  const pauseButton = clickButtonContaining('暂停')
  check('pause button clicked while running', Boolean(pauseButton))
  await waitFor(() => bodyText().includes('PAUSED'), 3_000, 'PAUSED tag')
  const progressWhilePaused = progressHeadline()
  await sleep(1_500)
  const progressAfterWait = progressHeadline()
  check('progress text frozen while paused', progressWhilePaused === progressAfterWait, `${progressWhilePaused} vs ${progressAfterWait}`)
  check('pause had already advanced some bytes before pausing', !progressBeforePause.includes('0.0%') || progressWhilePaused !== progressBeforePause,
    `before=${progressBeforePause} paused=${progressWhilePaused}`)

  const resumeButton = clickButtonContaining('继续调度')
  check('继续调度 clicked', Boolean(resumeButton))
  const secondRecord = await waitFor(() => bodyText().includes('RUN-0250'), 30_000, 'RUN-0250 appended')
  check('resumed run appends RUN-0250', secondRecord)
  await sleep(400)
  check('record cards now 3', recordCards() === 3, `cards=${recordCards()}`)
  check('fresh run confirmed all six shards in restore table',
    document.querySelectorAll('#restore .status-ok').length === 6,
    `ok rows=${document.querySelectorAll('#restore .status-ok').length}`)

  console.log('\n[DOM-4] Armed transfer fault -> failed record -> recovery')
  clickButtonContaining('再次运行调度')
  await sleep(150)
  const faultSelect = document.getElementById('fault-phase') as HTMLSelectElement | null
  check('fault phase select exists', Boolean(faultSelect))
  if (faultSelect) {
    faultSelect.value = 'transfer'
    faultSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  const injectButton = findButton((b) => (b.textContent ?? '').includes('注入故障') && !b.disabled)
  check('inject-fault button available', Boolean(injectButton))
  injectButton?.click()
  const failedRecord = await waitFor(
    () => document.querySelector('.record-card.record-failed') !== null && bodyText().includes('RUN-0251'),
    20_000,
    'failed RUN-0251',
  )
  check('armed transfer fault produces failed RUN-0251 card', failedRecord)
  await sleep(400)
  check('failure phase label shown in scheduler notice', bodyText().includes('运行在「批次传输」阶段失败'))
  const failedCard = Array.from(document.querySelectorAll('.record-card')).find((card) => card.textContent?.includes('RUN-0251'))
  check('failed record preserves 失败阶段 field', failedCard?.textContent?.includes('失败阶段') && failedCard?.textContent?.includes('批次传输'))
  check('failed record keeps history (4 cards)', recordCards() === 4, `cards=${recordCards()}`)

  const recoverButton = clickButtonContaining('从确认边界恢复')
  check('recovery button clicked', Boolean(recoverButton))
  const recoveredRecord = await waitFor(() => bodyText().includes('RUN-0252'), 30_000, 'recovery RUN-0252')
  check('recovery run appends RUN-0252 (history not overwritten)', recoveredRecord)
  await sleep(500)
  check('record cards now 5 and seed RUN-0248 still present',
    recordCards() === 5 && bodyText().includes('RUN-0248'),
    `cards=${recordCards()}`)
  const card252 = Array.from(document.querySelectorAll('.record-card')).find((card) => card.textContent?.includes('RUN-0252'))
  check('RUN-0252 recovery record is completed', card252?.querySelector('.record-status')?.textContent?.includes('已完成') ?? false)
  check('recovery conclusion visible', bodyText().includes('恢复结论：可恢复'))

  console.log(`\n${failures === 0 ? 'DOM SMOKE PASSED' : `${failures} DOM CHECK(S) FAILED`} — ${checks} assertions\n`)
  root.unmount()
  // The App interval is cleared by unmount; exit explicitly for the smoke runner.
  setTimeout(() => process.exit(failures === 0 ? 0 : 1), 200)
}

main().catch((error) => {
  console.error('DOM SMOKE CRASHED', error)
  process.exit(1)
})
