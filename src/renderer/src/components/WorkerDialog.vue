<script setup lang="ts">
/**
 * Automations phase 6, S-8 — New worker and "Hand off to a worker…" (design.md §6 "Worker dialog",
 * PRD §5.2, §7.14). Mounted once by `App.vue` while the workers store's `dialog` is set, keyed on
 * its `seq`, so every opening starts a new form.
 *
 * The dialog opens at once. The branch's PR (from what Harnu already knows, then a shared read) and
 * the brief arrive later and fill only what the operator has not touched (`lib/worker-form.ts`).
 * A brief that lands after the dialog closed, or for a session the form no longer hands off, is
 * dropped. **Start worker** never waits for it. It does wait for the branch's PR, which decides what
 * ends the worker: until that is read, or a finish is chosen, no finish is selected.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, ChevronDown, LoaderCircle, TriangleAlert } from '@lucide/vue'
import Dialog from './ui/Dialog.vue'
import Button from './ui/Button.vue'
import SegmentedControl from './ui/SegmentedControl.vue'
import FolderCombobox from './ui/FolderCombobox.vue'
import type { StartupMode } from '../../../preload'
import { useSessionsStore } from '../stores/sessions'
import { useAutomationsStore } from '../stores/automations'
import { useUiStore } from '../stores/ui'
import { useWorkersStore } from '../stores/workers'
import { sessionTitle } from '../lib/session-label'
import { allowedModel, type Allowed, type Translate } from '../lib/workers-view'
import {
  applyBranchPr,
  applyBrief,
  briefRequest,
  BRIEF_MAX,
  draftOf,
  FINISH_KINDS,
  GOAL_MAX,
  hasPrWakes,
  isBlockedFolder,
  newForm,
  pickPr,
  PR_WAIT_MS,
  problems,
  repoOfPullsUrl,
  setFolder,
  takenBy,
  type FinishKind,
  type FormPr,
  type Problem,
  type WorkerForm
} from '../lib/worker-form'

const { t } = useI18n()
const sessions = useSessionsStore()
const workers = useWorkersStore()
const automations = useAutomationsStore()
const ui = useUiStore()

/** A target the list under the field offers. */
interface Target {
  key: string
  label: string
}

/** What had the keyboard when the dialog opened: it gets it back when the dialog is closed. */
const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null

const goalOf = (n: number): string => t('automations.worker.form.goalPr', { n })

/** What the dialog was opened from, read once: the component is keyed on the opening. */
function initialForm(): WorkerForm {
  const opened = workers.dialog
  if (opened?.kind !== 'handOff') {
    const folder = opened?.folder
    return newForm({ folder, branch: branchOf(folder) })
  }
  const host = sessions.folders.find((f) =>
    f.sessions.some((s) => s.sessionId === opened.sessionId)
  )
  const session = host?.sessions.find((s) => s.sessionId === opened.sessionId)
  return newForm({
    folder: host?.path,
    sourceSessionId: opened.sessionId,
    branch: session?.gitBranch || host?.gitBranch || undefined,
    title: session ? sessionTitle(session, host!.sessions, t) : ''
  })
}

function branchOf(folder: string | undefined): string | undefined {
  return sessions.folders.find((f) => f.path === folder)?.gitBranch || undefined
}

const form = ref<WorkerForm>(initialForm())
const prs = ref<FormPr[]>([])
const steps = ref<(Target & { missionId: string; stepId: string })[]>([])
const cards = ref<Target[]>([])
/** The mode the worker would start with; `null` while it is being read. */
const startup = ref<StartupMode | null>(null)
const loadingTargets = ref(false)
// Loading from the opening: the brief is asked once the PR is known.
const briefLoading = ref(!!form.value.sourceSessionId && !!form.value.folder)
/** Whether the branch's PR is known; `done` also when there is none to know. */
const branchRead = ref<'pending' | 'done' | 'failed'>('done')
/** The branch's known PR, when a fresh read found it closed or merged. */
const closedPr = ref<number | null>(null)
/** The worker the engine named when it refused a second one for this PR. */
const existing = ref<{ id: string; pr: string; number: number } | null>(null)
const listOpen = ref(false)
const targetField = ref<HTMLButtonElement | null>(null)
const attempted = ref(false)
const saving = ref(false)
const startError = ref<string | null>(null)

/** The session is a bot's: a worker would not be held by its rules (ADR-0030). */
const refusedSource = ref<string | null>(null)
const ofBot = computed(
  () => refusedSource.value !== null && refusedSource.value === form.value.sourceSessionId
)

async function askHandOff(): Promise<void> {
  const { sourceSessionId: sessionId, folder } = form.value
  if (!sessionId) return
  // Main judges Start again, so a read that fails refuses nothing here.
  const no = await quietly(() => window.api.workersHandOffRefusal({ sessionId, folder }))
  if (no === 'BOT_SESSION') refusedSource.value = sessionId
}
void askHandOff()

let alive = true
let prTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => {
  alive = false
  clearTimeout(prTimer)
})

const blocked = (folder: string): boolean =>
  isBlockedFolder(folder, sessions.agentDeniedPaths, sessions.folders)
const projects = computed(() => sessions.folders.filter((f) => !blocked(f.path)))

// ── What the project offers ──────────────────────────────────────────────────────────────────
interface Snapshot {
  graph?: {
    nodes?: { pr: { number: number; title: string; branch: string; state: string } }[]
    defaultBranch?: string
  }
}

function openPrs(snapshot: Snapshot | null, repo: string): FormPr[] {
  return (snapshot?.graph?.nodes ?? [])
    .filter((n) => n.pr.state === 'OPEN')
    .map((n) => ({ repo, number: n.pr.number, branch: n.pr.branch, title: n.pr.title }))
}

/** A read that fails offers nothing: the dialog still starts an "I confirm" worker. */
async function quietly<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (err) {
    console.warn('[workers] the dialog could not read:', err)
    return null
  }
}

/** The PR number the last brief was asked about (`null`: none); `undefined` before any request. */
let askedPr: number | null | undefined
let briefSeq = 0

async function askBrief(): Promise<void> {
  if (askedPr !== undefined) return
  const request = briefRequest(form.value)
  if (!request || blocked(form.value.folder)) {
    briefLoading.value = false
    return
  }
  askedPr = request.pr?.number ?? null
  const seq = ++briefSeq
  briefLoading.value = true
  const text = await quietly(() => window.api.workersBrief(request))
  if (!alive || seq !== briefSeq) return
  briefLoading.value = false
  form.value = applyBrief(form.value, request.sessionId, text ?? '', request.pr?.number)
}

// A brief about one PR is not one about another: an untouched one is dropped and asked again.
watch(
  () => briefRequest(form.value)?.pr?.number ?? null,
  (pr) => {
    if (askedPr === undefined || askedPr === null || askedPr === pr) return
    if (form.value.touched.brief || !form.value.sourceSessionId) return
    form.value = { ...form.value, brief: '' }
    askedPr = undefined
    void askBrief()
  }
)

async function readProject(folder: string): Promise<void> {
  prs.value = []
  steps.value = []
  cards.value = []
  startup.value = null
  closedPr.value = null
  if (!folder) return
  const current = (): boolean => alive && form.value.folder === folder
  loadingTargets.value = true

  void quietly(() => window.api.claudeConfigStartupMode(folder)).then((read) => {
    if (current()) startup.value = read ?? { kind: 'unknown' }
  })
  void quietly(() => window.api.missionList([folder])).then((list) => {
    if (!current()) return
    steps.value = (list?.views ?? []).flatMap((view) =>
      view.mission.steps
        .filter((s) => !['done', 'verified'].includes(view.progress.states[s.id]))
        .map((s) => ({
          key: `${view.mission.id} ${s.id}`,
          label: `${view.title} · ${s.title}`,
          missionId: view.mission.id,
          stepId: s.id
        }))
    )
  })
  void quietly(() => window.api.roadmapPeek(folder)).then((peek) => {
    if (!current()) return
    cards.value = (peek && 'active' in peek ? peek.active : []).map((c) => ({
      key: c.slug,
      label: c.title
    }))
  })

  const branch = form.value.branch
  const settle = (read: 'done' | 'failed'): void => {
    clearTimeout(prTimer)
    // Only a branch can have a PR that could not be read.
    branchRead.value = branch ? read : 'done'
    void askBrief()
  }
  clearTimeout(prTimer)
  branchRead.value = branch ? 'pending' : 'done'
  if (branch) {
    // A read that hangs must not hold the form; a late answer still applies.
    prTimer = setTimeout(() => {
      if (!current()) return
      loadingTargets.value = false
      settle('failed')
    }, PR_WAIT_MS)
  }

  // `undefined` is a read that failed; `null`, a folder that is not on GitHub.
  let url: string | null | undefined
  try {
    url = await window.api.githubPullsUrl(folder)
  } catch (err) {
    console.warn('[workers] the dialog could not read:', err)
  }
  if (!current()) return
  const repo = repoOfPullsUrl(url)
  if (!repo) {
    loadingTargets.value = false
    form.value = applyBranchPr(form.value, null, goalOf)
    settle(url === undefined ? 'failed' : 'done')
    return
  }
  form.value = { ...form.value, repo }
  const branchPr = (): FormPr | null =>
    prs.value.find((p) => p.branch === form.value.branch) ?? null
  const apply = (snapshot: Snapshot | null): void => {
    const before = form.value.knownPr
    prs.value = openPrs(snapshot, repo)
    form.value = applyBranchPr(form.value, branchPr(), goalOf)
    if (before && !form.value.knownPr) closedPr.value = before.number
  }

  // What Harnu already knows answers at once; the read after it may be newer.
  const known = await quietly(() => window.api.prStackLast(folder))
  if (!current()) return
  if (known) apply(known)
  if (branchPr()) settle('done')
  let read = await quietly(() => window.api.prStackLoad(folder, undefined, { opening: true }))
  if (!current()) return
  const found = (snapshot: Snapshot): boolean =>
    openPrs(snapshot, repo).some((p) => p.branch === branch)
  // The shared read may be older than the PR: the session may have just opened it.
  // The default branch has no PR of its own: nothing to read a second time.
  const own = branch !== read?.graph?.defaultBranch
  if (branch && own && read && !read.ghFailure && !found(read)) {
    read = await quietly(() => window.api.prStackLoad(folder))
    if (!current()) return
  }
  loadingTargets.value = false
  // A failed read carries no PR: what is known stays.
  if (read && !read.ghFailure) {
    apply(read)
    settle('done')
  } else {
    settle(branchPr() ? 'done' : 'failed')
  }
}

watch(
  () => form.value.folder,
  (folder) => void readProject(folder),
  { immediate: true }
)

// ── The fields ───────────────────────────────────────────────────────────────────────────────
function onProject(folder: string): void {
  form.value = setFolder(form.value, folder, branchOf(folder))
  briefLoading.value = false
  listOpen.value = false
}

/** "Choose another folder…": the native picker, then the sidebar pin, as the automation dialog. */
async function chooseProject(): Promise<void> {
  const { path } = await window.api.dialogOpenDirectory()
  if (!path) return
  try {
    await window.api.userProjectsAdd({
      path,
      alias:
        path
          .replace(/[/\\]+$/, '')
          .split(/[/\\]/)
          .pop() ?? path,
      addedAt: new Date().toISOString(),
      worktrees: []
    })
    await sessions.reloadModel()
  } catch {
    // Best effort: the worker still gets the folder if the sidebar pin failed.
  }
  if (alive) onProject(path)
}

function onGoal(e: Event): void {
  const value = (e.target as HTMLInputElement).value
  form.value = { ...form.value, goal: value, touched: { ...form.value.touched, goal: true } }
}

function onBrief(e: Event): void {
  const value = (e.target as HTMLTextAreaElement).value
  form.value = { ...form.value, brief: value, touched: { ...form.value.touched, brief: true } }
}

const finishOptions = computed(() =>
  FINISH_KINDS.map((value) => ({ value, label: t(`automations.worker.form.finish.${value}`) }))
)
/** No finish is selected while the branch's PR, which would pick it, is not known. */
const unresolved = computed(() => branchRead.value !== 'done' && !form.value.touched.finish)
const finishModel = computed({
  get: () => (unresolved.value ? undefined : form.value.finishKind),
  set: (kind: string | number | boolean | undefined) => {
    const finishKind = kind as FinishKind
    form.value = {
      ...form.value,
      finishKind,
      pr: form.value.pr ?? form.value.knownPr,
      touched: { ...form.value.touched, finish: true }
    }
    listOpen.value = false
  }
})

/** The list under the target field, per finish. */
const targets = computed<{ items: Target[]; chosen: string | null; pick: string; none: string }>(
  () => {
    const f = form.value
    const words = 'automations.worker.form.'
    if (f.finishKind === 'step') {
      return {
        items: steps.value,
        chosen: f.step ? `${f.step.missionId} ${f.step.stepId}` : null,
        pick: t(`${words}pickStep`),
        none: t(`${words}noSteps`)
      }
    }
    if (f.finishKind === 'card') {
      return {
        items: cards.value,
        chosen: f.card,
        pick: t(`${words}pickCard`),
        none: t(`${words}noCards`)
      }
    }
    return {
      items: prs.value.map((p) => ({ key: String(p.number), label: `#${p.number} ${p.title}` })),
      chosen: f.pr ? String(f.pr.number) : null,
      pick: t(`${words}pickPr`),
      none: t(`${words}noPrs`)
    }
  }
)
const chosenLabel = computed(() => {
  const { items, chosen, pick } = targets.value
  if (chosen === null) return pick
  const found = items.find((i) => i.key === chosen)
  if (found) return found.label
  const pr = form.value.pr
  return form.value.finishKind === 'pr' && pr ? `#${pr.number} ${pr.title}` : pick
})

function pickTarget(key: string): void {
  const touched = { ...form.value.touched, finish: true }
  if (form.value.finishKind === 'pr') {
    const pr = prs.value.find((p) => String(p.number) === key)
    if (pr) form.value = pickPr(form.value, pr, goalOf)
  } else if (form.value.finishKind === 'card') {
    form.value = { ...form.value, card: key, touched }
  } else {
    const step = steps.value.find((s) => s.key === key)
    if (step) {
      const { missionId, stepId } = step
      form.value = { ...form.value, step: { missionId, stepId }, touched }
    }
  }
  listOpen.value = false
}

function setNumber(field: 'days' | 'maxWakes' | 'checksTimes', e: Event): void {
  form.value = { ...form.value, [field]: Number((e.target as HTMLInputElement).value) }
}

function onChecksBranch(e: Event): void {
  form.value = { ...form.value, checksBranch: (e.target as HTMLInputElement).value }
}

type WakeKey = keyof WorkerForm['wakes']
const wakeRows = computed<WakeKey[]>(() => [
  ...(hasPrWakes(form.value) ? (['checkRed', 'review', 'conflict'] as const) : []),
  ...(form.value.finishKind === 'step' ? (['stepDone'] as const) : []),
  'daily'
])
function toggleWake(key: WakeKey): void {
  form.value = { ...form.value, wakes: { ...form.value.wakes, [key]: !form.value.wakes[key] } }
}

// ── Allowed to ───────────────────────────────────────────────────────────────────────────────
const allowed = computed<Allowed>(() =>
  form.value.folder
    ? allowedModel(startup.value, t as Translate)
    : { text: t('automations.worker.form.modeNoProject') }
)

// ── Start ────────────────────────────────────────────────────────────────────────────────────
const taken = computed(() => takenBy(form.value, workers.items, prs.value))
const found = computed<Problem[]>(() =>
  problems(form.value, { workers: workers.items, blocked, prs: prs.value })
)
const prKey = (pr: { repo: string; number: number } | undefined): string =>
  pr ? `${pr.repo}#${pr.number}` : ''
/** The worker that has the form's PR: one already listed, or the one the engine just named. */
const holder = computed(() => {
  if (taken.value) return { id: taken.value.worker.id, number: taken.value.number }
  const named = existing.value
  return named && prKey(draftOf(form.value, prs.value)?.pr) === named.pr ? named : null
})
const refused = (problem: Problem): boolean => attempted.value && found.value.includes(problem)
const badNumber = (n: number): boolean => !(Number.isSafeInteger(n) && n > 0)

/** The first field Start refused, in the order drawn. */
async function focusRefused(): Promise<void> {
  await nextTick()
  document.querySelector<HTMLElement>('[data-dsqa-part=worker-dialog] [aria-invalid=true]')?.focus()
}

/** Cancel, ✕, scrim and Esc; Esc closes an open target list first. */
function close(reason?: 'esc' | 'scrim' | 'button'): void {
  if (reason === 'esc' && listOpen.value) {
    listOpen.value = false
    void nextTick(() => targetField.value?.focus())
    return
  }
  workers.closeDialog()
  // `App.vue` removes the dialog with its state, before its focus trap can give the focus back.
  void nextTick(() => opener?.isConnected && opener.focus())
}

function show(id: string): void {
  workers.closeDialog()
  ui.openScheduler()
  automations.open('worker', id)
}

async function onStart(): Promise<void> {
  attempted.value = true
  startError.value = null
  const draft = draftOf(form.value, prs.value)
  if (saving.value || unresolved.value || ofBot.value) return
  if (found.value.length > 0 || !draft) return focusRefused()
  saving.value = true
  const answer = await workers.start(draft)
  saving.value = false
  // Closed while main answered: the operator moved on.
  if (!alive) return
  if (answer.ok) show(answer.worker.id)
  else if (answer.code === 'WORKER_EXISTS' && answer.workerId && draft.pr) {
    // Said here, so what was typed is not lost.
    existing.value = { id: answer.workerId, pr: prKey(draft.pr), number: draft.pr.number }
  } else if (answer.code === 'FOLDER_NOT_ALLOWED') {
    startError.value = t('automations.worker.form.blocked')
  } else if (answer.code === 'BOT_SESSION') refusedSource.value = draft.sourceSessionId ?? null
  else startError.value = answer.error ?? answer.code
}

const INPUT =
  'h-8 rounded-[5px] border bg-bg px-2.5 text-[12.5px] text-text outline-none focus-visible:border-accent-line'
const inputBorder = (bad: boolean): string => (bad ? 'border-red-line' : 'border-border-2')
const FIELD = 'grid grid-cols-[92px_minmax(0,1fr)] gap-3'
const LABEL = 'pt-1.5 text-[12.5px] leading-5 text-text-2'
const HINT = 'mt-1.5 text-[11px] leading-4 text-text-3'
const REFUSAL = 'mt-1.5 text-[11px] leading-4 text-red'
</script>

<template>
  <Dialog
    :open="workers.dialog !== null"
    data-dsqa-part="worker-dialog"
    size="lg"
    :title="t('automations.worker.new')"
    initial-focus="#worker-goal"
    @close="close"
  >
    <div class="flex flex-col gap-4">
      <div :class="FIELD" data-field="goal">
        <label for="worker-goal" :class="LABEL">{{ t('automations.worker.form.goal') }}</label>
        <div>
          <input
            id="worker-goal"
            type="text"
            class="w-full"
            :maxlength="GOAL_MAX"
            :class="[INPUT, inputBorder(refused('goal'))]"
            :aria-invalid="refused('goal') ? 'true' : undefined"
            :aria-describedby="refused('goal') ? 'worker-refusal-goal' : undefined"
            :value="form.goal"
            @input="onGoal"
          />
          <p v-if="refused('goal')" id="worker-refusal-goal" data-refusal="goal" :class="REFUSAL">
            {{ t('automations.worker.form.needGoal') }}
          </p>
        </div>
      </div>

      <div :class="FIELD" data-field="project">
        <label for="worker-project" :class="LABEL">{{
          t('automations.worker.form.project')
        }}</label>
        <div class="min-w-0">
          <FolderCombobox
            id="worker-project"
            :model-value="form.folder"
            :folders="projects"
            :placeholder="t('automations.worker.form.projectPick')"
            :search-placeholder="t('scheduler.folderCombobox.searchPlaceholder')"
            :no-match-label="t('scheduler.folderCombobox.noMatch')"
            :choose-another-label="t('scheduler.folderCombobox.chooseAnother')"
            :invalid="refused('project') || refused('blocked')"
            describedby="worker-refusal-project"
            @update:model-value="onProject"
            @choose-folder="chooseProject"
          />
          <p
            v-if="found.includes('blocked')"
            id="worker-refusal-project"
            data-refusal="blocked"
            :class="REFUSAL"
          >
            {{ t('automations.worker.form.blocked') }}
          </p>
          <p
            v-else-if="refused('project')"
            id="worker-refusal-project"
            data-refusal="project"
            :class="REFUSAL"
          >
            {{ t('automations.worker.form.needProject') }}
          </p>
        </div>
      </div>

      <div :class="FIELD" data-field="finish">
        <span :class="LABEL">{{ t('automations.worker.endsWhen') }}</span>
        <div class="flex min-w-0 flex-col gap-1.5">
          <SegmentedControl
            v-model="finishModel"
            data-test="finish"
            :options="finishOptions"
            :aria-label="t('automations.worker.endsWhen')"
          />

          <p
            v-if="branchRead === 'pending' && unresolved"
            data-test="pr-read"
            role="status"
            :class="HINT"
            class="mt-0"
          >
            {{ t('automations.worker.form.prLooking') }}
          </p>
          <p
            v-else-if="branchRead === 'failed' && unresolved"
            data-test="pr-read"
            role="status"
            :class="HINT"
            class="mt-0"
          >
            {{ t('automations.worker.form.prFailed') }}
          </p>

          <p
            v-if="closedPr && !form.touched.finish"
            data-test="pr-closed"
            role="status"
            :class="HINT"
            class="mt-0"
          >
            {{ t('automations.worker.form.prClosed', { n: closedPr }) }}
          </p>

          <div
            v-if="!unresolved && form.finishKind === 'checks'"
            class="flex flex-wrap items-center gap-2"
          >
            <input
              type="text"
              data-test="checks-branch"
              class="min-w-0 flex-1 font-mono"
              :class="[INPUT, inputBorder(refused('target'))]"
              :value="form.checksBranch"
              :aria-invalid="refused('target') && !form.checksBranch.trim() ? 'true' : undefined"
              :aria-describedby="refused('target') ? 'worker-refusal-target' : undefined"
              :aria-label="t('automations.worker.form.branch')"
              :placeholder="t('automations.worker.form.branch')"
              @input="onChecksBranch"
            />
            <input
              type="number"
              min="1"
              class="w-14 font-mono tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
              :class="[INPUT, inputBorder(refused('target'))]"
              :value="form.checksTimes"
              :aria-invalid="refused('target') && badNumber(form.checksTimes) ? 'true' : undefined"
              :aria-describedby="refused('target') ? 'worker-refusal-target' : undefined"
              :aria-label="t('automations.worker.form.times')"
              @input="setNumber('checksTimes', $event)"
            />
            <span class="text-[12px] text-text-3">{{ t('automations.worker.form.times') }}</span>
          </div>

          <template v-else-if="!unresolved && form.finishKind !== 'confirm'">
            <button
              ref="targetField"
              type="button"
              data-test="target-field"
              :aria-invalid="refused('target') ? 'true' : undefined"
              :aria-describedby="refused('target') ? 'worker-refusal-target' : undefined"
              class="flex w-full items-center gap-2 text-left"
              :class="[INPUT, inputBorder(refused('target'))]"
              :aria-expanded="listOpen"
              @click="listOpen = !listOpen"
            >
              <span
                class="min-w-0 flex-1 truncate"
                :class="targets.chosen === null && 'text-text-4'"
                >{{ chosenLabel }}</span
              >
              <ChevronDown
                :size="13"
                :stroke-width="1.7"
                class="flex-none text-text-3"
                aria-hidden="true"
              />
            </button>
            <div
              v-if="listOpen"
              data-test="target-list"
              class="scrollable max-h-[148px] overflow-y-auto rounded-[5px] border border-border bg-surface-2 p-1"
            >
              <button
                v-for="item in targets.items"
                :key="item.key"
                type="button"
                :data-target="item.key"
                :aria-pressed="targets.chosen === item.key"
                class="flex h-7 w-full items-center gap-2 rounded-[5px] px-2 text-left text-[12px] text-text hover:bg-surface"
                @click="pickTarget(item.key)"
              >
                <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
                <Check
                  v-if="targets.chosen === item.key"
                  :size="12"
                  :stroke-width="2"
                  class="flex-none text-accent"
                  aria-hidden="true"
                />
              </button>
              <p v-if="targets.items.length === 0" class="px-2 py-1 text-[11px] text-text-3">
                {{ loadingTargets ? t('automations.worker.form.loading') : targets.none }}
              </p>
            </div>
          </template>

          <p
            v-if="refused('target')"
            id="worker-refusal-target"
            data-refusal="target"
            :class="REFUSAL"
            class="mt-0"
          >
            {{ t('automations.worker.form.needTarget') }}
          </p>
          <div
            v-if="holder"
            data-test="exists"
            role="status"
            class="flex flex-wrap items-center gap-2 text-[11.5px] leading-4 text-text-2"
          >
            <TriangleAlert
              :size="12"
              :stroke-width="1.7"
              class="flex-none text-warning"
              aria-hidden="true"
            />
            {{ t('automations.worker.form.exists', { n: holder.number }) }}
            <button
              type="button"
              data-test="open-worker"
              class="font-medium text-accent hover:underline"
              @click="show(holder.id)"
            >
              {{ t('automations.worker.form.openWorker') }}
            </button>
          </div>
          <span v-if="!unresolved && form.finishKind !== 'confirm'" :class="HINT" class="mt-0">{{
            t('automations.worker.endsHint')
          }}</span>
        </div>
      </div>

      <div :class="FIELD" data-field="wakes">
        <span :class="LABEL">{{ t('automations.worker.wakesWhen') }}</span>
        <div class="flex flex-col">
          <label
            v-for="key in wakeRows"
            :key="key"
            class="flex min-h-[34px] items-center gap-2.5 text-[12.5px] text-text not-first:border-t not-first:border-border"
          >
            <span class="relative flex size-3.5 flex-none">
              <input
                type="checkbox"
                class="peer absolute inset-0 m-0 size-3.5 cursor-pointer appearance-none rounded-[var(--radius-xs)] border border-border-2 bg-bg checked:border-accent checked:bg-accent"
                :data-wake="key"
                :checked="form.wakes[key]"
                @change="toggleWake(key)"
              />
              <Check
                :size="11"
                :stroke-width="3"
                class="pointer-events-none absolute top-[1.5px] left-[1.5px] hidden text-accent-ink peer-checked:block"
                aria-hidden="true"
              />
            </span>
            {{ t(`automations.worker.form.wake.${key}`) }}
          </label>
        </div>
      </div>

      <div :class="FIELD" data-field="limits">
        <span :class="LABEL">{{ t('automations.worker.givesUpAfter') }}</span>
        <div>
          <div class="flex flex-wrap items-center gap-2 text-[12.5px] text-text-3">
            <span>{{ t('automations.worker.form.after') }}</span>
            <input
              type="number"
              min="1"
              class="w-14 font-mono tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
              :class="[INPUT, inputBorder(refused('limits'))]"
              :value="form.days"
              :aria-invalid="refused('limits') && badNumber(form.days) ? 'true' : undefined"
              :aria-describedby="refused('limits') ? 'worker-refusal-limits' : undefined"
              :aria-label="t('automations.worker.form.days')"
              @input="setNumber('days', $event)"
            />
            <span>{{ t('automations.worker.form.daysOr') }}</span>
            <input
              type="number"
              min="1"
              class="w-14 font-mono tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
              :class="[INPUT, inputBorder(refused('limits'))]"
              :value="form.maxWakes"
              :aria-invalid="refused('limits') && badNumber(form.maxWakes) ? 'true' : undefined"
              :aria-describedby="refused('limits') ? 'worker-refusal-limits' : undefined"
              :aria-label="t('automations.worker.form.wakes')"
              @input="setNumber('maxWakes', $event)"
            />
            <span>{{ t('automations.worker.givesUp') }}</span>
          </div>
          <p
            v-if="refused('limits')"
            id="worker-refusal-limits"
            data-refusal="limits"
            :class="REFUSAL"
          >
            {{ t('automations.worker.form.needLimits') }}
          </p>
        </div>
      </div>

      <div :class="FIELD" data-field="brief">
        <label for="worker-brief" :class="LABEL">{{ t('automations.worker.form.brief') }}</label>
        <div>
          <textarea
            id="worker-brief"
            class="h-[66px] w-full resize-none py-1.5"
            :class="[INPUT, inputBorder(false)]"
            :maxlength="BRIEF_MAX"
            :value="form.brief"
            :aria-busy="briefLoading"
            @input="onBrief"
          />
          <p
            v-if="briefLoading"
            data-test="brief-loading"
            role="status"
            class="flex items-center gap-1.5"
            :class="HINT"
          >
            <LoaderCircle
              :size="11"
              :stroke-width="1.7"
              class="flex-none animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {{ t('automations.worker.form.briefLoading') }}
          </p>
        </div>
      </div>

      <div :class="FIELD" data-field="allowed">
        <span :class="LABEL">{{ t('automations.worker.allowed') }}</span>
        <div data-test="allowed" class="pt-1.5 text-[12.5px] leading-5 text-text-2">
          <div
            v-if="allowed.warn"
            class="rounded-[5px] border border-red-line bg-red-soft px-2.5 py-[9px] text-[11.5px] leading-[17px]"
          >
            {{ allowed.text }}
          </div>
          <template v-else>{{ allowed.text }}</template>
          <p v-if="allowed.mode" :class="HINT">
            {{ t('automations.worker.form.mode', { mode: allowed.mode }) }}
          </p>
        </div>
      </div>

      <p v-if="ofBot" role="alert" data-test="of-bot" :class="REFUSAL">
        {{ t('automations.worker.form.botSession') }}
      </p>
      <p v-if="workers.readOnly || startError" role="alert" :class="REFUSAL">
        {{ startError ?? workers.readOnly }}
      </p>
    </div>

    <template #meta>
      <span class="text-[11px] leading-4 text-text-3">{{
        t('automations.worker.form.caption')
      }}</span>
    </template>
    <template #footer>
      <Button variant="ghost" data-test="cancel" @click="close()">{{
        t('automations.form.cancel')
      }}</Button>
      <Button
        variant="primary"
        data-test="start"
        :disabled="saving || unresolved || ofBot || !!workers.readOnly"
        @click="onStart"
        >{{ t('automations.worker.start') }}</Button
      >
    </template>
  </Dialog>
</template>
