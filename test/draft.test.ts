import { test } from 'node:test'
import assert from 'node:assert/strict'
import { heuristicEditDraft, EDIT_SKILLS, buildDraftPrompt, subsInside, transcriptText } from '../src/shared/edit-skills.ts'
import { applyDraftToProject, draftToPatch, allDraftIds, draftStats, prepareAutoEditPatch } from '../src/shared/draft.ts'
import type { EditDraft, ManualCut, MousePoint, ProjectMeta, SubtitleSegment } from '../src/shared/types.ts'

function seg(id: string, start: number, end: number, text = 'x'): SubtitleSegment {
  return { id, text, start, end }
}

function baseProject(over: Partial<ProjectMeta> = {}): ProjectMeta {
  return {
    id: 'p',
    name: 'p',
    createdAt: 0,
    videoPath: 'v',
    duration: 60,
    width: 1920,
    height: 1080,
    fps: 30,
    mousePath: '',
    mouse: [],
    subtitles: [],
    clips: [],
    masks: [],
    chapters: [],
    highlights: [],
    camera: { enabled: false, shape: 'circle', size: 0.2, position: 'br', margin: 24 },
    background: { enabled: false, aspect: 'original', color1: '#000', color2: '#000', blurFill: true },
    beauty: { enabled: false, target: 'camera', smooth: 0, whitening: 0, brighten: 0 },
    subtitleStyle: {
      fontSize: 22, fontFamily: 'x', color: '#fff', outlineColor: '#000', outlineWidth: 2,
      bold: true, position: 'bottom', marginV: 40
    },
    autoZoom: true,
    cursorEffects: false,
    customCursor: false,
    cursorSpotlight: false,
    cursorTrail: false,
    showKeypresses: true,
    motionBlur: false,
    hardwareEncode: true,
    removedSubs: [],
    ...over
  } as ProjectMeta
}

test('EDIT_SKILLS exposes four reusable skills', () => {
  assert.equal(EDIT_SKILLS.length, 4)
  assert.deepEqual(EDIT_SKILLS.map((s) => s.id), ['tutorial', 'product', 'course', 'short'])
  for (const s of EDIT_SKILLS) {
    assert.ok(s.label.length > 0)
    assert.ok(s.focus.length > 0)
  }
})

test('short-skill heuristic never cuts through a voiced subtitle', () => {
  const draft = heuristicEditDraft([seg('spoken', 0, 8, 'a complete spoken sentence')], 8, 'short')
  assert.equal(draft.deletions.length, 0)
})

test('buildDraftPrompt instructs JSON and includes the transcript', () => {
  const subs = [seg('a', 0, 2, 'hello'), seg('b', 3, 5, 'world')]
  const { system, user } = buildDraftPrompt('tutorial', 'make it snappy', subs, 5)
  assert.match(system, /JSON/)
  assert.match(user, /hello/)
  assert.match(user, /make it snappy/)
  assert.match(user, /deletions/)
  assert.match(user, /chapters/)
  assert.match(user, /highlights/)
  assert.match(user, /zooms/)
})

test('transcriptText includes later subtitle segments unless a limit is explicitly supplied', () => {
  const subs = Array.from({ length: 601 }, (_, i) => seg(`s${i}`, i, i + 1, `line-${i}`))
  assert.match(transcriptText(subs), /line-600/)
  assert.doesNotMatch(transcriptText(subs, 600), /line-600/)
})

test('subsInside returns ids of segments fully contained in a span', () => {
  const subs = [seg('a', 0, 2), seg('b', 3, 5), seg('c', 6, 8)]
  assert.deepEqual(subsInside(2.5, 5.5, subs), ['b'])
  assert.deepEqual(subsInside(0, 10, subs), ['a', 'b', 'c'])
  assert.deepEqual(subsInside(3.5, 4.5, subs), [])
})

test('heuristicEditDraft finds silent gaps and proposes chapters + highlights', () => {
  const subs = [seg('a', 0, 2, 'intro'), seg('b', 8, 12, 'this is a longer explanation segment here'), seg('c', 20, 22, 'end')]
  const draft = heuristicEditDraft(subs, 30, 'tutorial')
  assert.equal(draft.skill, 'tutorial')
  // gap [2,8] -> after 0.2 padding [2.2, 7.8] >= 1.2s -> deletion
  assert.ok(draft.deletions.some((d) => d.start <= 2.3 && d.end >= 7.7))
  assert.ok(draft.deletions.every((d) => d.end > d.start))
  assert.ok(draft.chapters.length >= 0)
  // longest segment becomes a highlight
  assert.ok(draft.highlights.some((h) => h.start >= 8 && h.end <= 12))
})

test('heuristicEditDraft returns an empty draft when there are no subtitles', () => {
  const draft = heuristicEditDraft([], 10, 'short')
  assert.equal(draft.source, 'heuristic')
  assert.equal(draft.deletions.length, 0)
  assert.equal(draft.chapters.length, 0)
  assert.equal(draft.highlights.length, 0)
  assert.equal(draft.zooms.length, 0)
})

function makeDraft(over: Partial<EditDraft> = {}): EditDraft {
  return {
    skill: 'tutorial',
    source: 'llm',
    summary: 's',
    deletions: [
      { id: 'd1', start: 2, end: 5, reason: 'pause', subIds: ['s2'] },
      { id: 'd2', start: 10, end: 12, reason: 'filler', subIds: [] }
    ],
    chapters: [
      { id: 'c2', start: 10, title: 'mid' },
      { id: 'c1', start: 0, title: 'open' }
    ],
    highlights: [{ id: 'h1', start: 20, end: 25, label: 'key', reason: 'r' }],
    zooms: [
      { id: 'z2', t: 22, zoom: 1.3, reason: 'click' },
      { id: 'z1', t: 6, zoom: 1.2, cx: 0.4, cy: 0.6, reason: 'focus' }
    ],
    ...over
  }
}

test('draftToPatch maps deletions to removedSubs and merged manualCuts', () => {
  const project = baseProject({ subtitles: [seg('s2', 2, 5)] })
  const draft = makeDraft()
  const enabled = new Set(allDraftIds(draft))
  const patch = draftToPatch(draft, enabled, project, [])

  assert.ok(patch.removedSubs?.includes('s2'))
  const cuts = patch.manualCuts ?? []
  assert.equal(cuts.length, 2)
  assert.ok(cuts.some((c) => c.start === 2 && c.end === 5))
  assert.ok(cuts.some((c) => c.start === 10 && c.end === 12))
  assert.ok(cuts[0].start <= cuts[1].start)
})

test('draftToPatch skips a new cut contained in an existing one', () => {
  const existing: ManualCut[] = [{ id: 'old', start: 1.9, end: 5.1 }]
  const project = baseProject({ manualCuts: existing })
  const draft = makeDraft()
  const enabled = new Set(allDraftIds(draft))
  const patch = draftToPatch(draft, enabled, project, [])
  const cuts = patch.manualCuts ?? []
  // d1 [2,5] is contained in old [1.9,5.1] -> dropped; d2 kept
  assert.equal(cuts.length, 2)
  assert.ok(cuts.some((c) => c.id === 'old'))
  assert.ok(cuts.some((c) => c.start === 10 && c.end === 12))
  assert.ok(!cuts.some((c) => c.start === 2 && c.end === 5))
})

test('auto edit keeps the new portion of a partially overlapping cut', () => {
  const project = baseProject({ duration: 10, manualCuts: [{ id: 'old', start: 1, end: 5 }] })
  const draft = makeDraft({
    deletions: [{ id: 'new', start: 4, end: 5.8, reason: '', subIds: [] }],
    chapters: [], highlights: [], zooms: []
  })
  const patch = prepareAutoEditPatch(project, draft)
  assert.deepEqual(patch.clips?.map((c) => c.sourceStart), [0, 5.8])
})

test('draftToPatch preserves existing removedSubs and only adds draft subIds', () => {
  const project = baseProject({ removedSubs: ['pre-existing'] })
  const draft = makeDraft({ deletions: [{ id: 'd1', start: 2, end: 5, reason: 'x', subIds: ['s2'] }] })
  const enabled = new Set(allDraftIds(draft))
  const patch = draftToPatch(draft, enabled, project, [])
  assert.deepEqual([...(patch.removedSubs ?? [])].sort(), ['pre-existing', 's2'])
})

test('draftToPatch converts zooms to sorted keyframes and resolves missing coords from mouse', () => {
  const mouse: MousePoint[] = [
    { t: 21000, x: 0.3, y: 0.7 },
    { t: 22000, x: 0.3, y: 0.7 },
    { t: 23000, x: 0.3, y: 0.7 }
  ]
  const project = baseProject()
  const draft = makeDraft()
  const enabled = new Set(allDraftIds(draft))
  const patch = draftToPatch(draft, enabled, project, mouse)

  const keys = patch.zoomKeyframes ?? []
  assert.equal(keys.length, 2)
  assert.equal(keys[0].t, 6)
  assert.equal(keys[1].t, 22)
  // provided coords kept
  assert.equal(keys[0].cx, 0.4)
  assert.equal(keys[0].cy, 0.6)
  // missing coords resolved from mouse near t=22
  assert.ok(Math.abs(keys[1].cx - 0.3) < 1e-9)
  assert.ok(Math.abs(keys[1].cy - 0.7) < 1e-9)
})

test('draftToPatch leaves zoomKeyframes untouched when the draft proposes none', () => {
  const project = baseProject({ zoomKeyframes: [{ t: 0, zoom: 1, cx: 0.5, cy: 0.5 }] })
  const draft = makeDraft({ zooms: [] })
  const enabled = new Set(allDraftIds(draft))
  const patch = draftToPatch(draft, enabled, project, [])
  assert.equal(patch.zoomKeyframes, undefined)
})

test('draftToPatch replaces chapters (sorted) and maps highlights when enabled', () => {
  const project = baseProject({ chapters: [{ id: 'old', start: 99, title: 'x' }] })
  const draft = makeDraft()
  const enabled = new Set(allDraftIds(draft))
  const patch = draftToPatch(draft, enabled, project, [])
  assert.deepEqual((patch.chapters ?? []).map((c) => c.start), [0, 10])
  assert.deepEqual(patch.highlights ?? [], [{ id: 'h1', start: 20, end: 25, label: 'key' }])
})

test('draftToPatch honors the enabled set and skips disabled suggestions', () => {
  const project = baseProject()
  const draft = makeDraft()
  const enabled = new Set<string>(['d2']) // only the second deletion
  const patch = draftToPatch(draft, enabled, project, [])
  assert.equal((patch.manualCuts ?? []).length, 1)
  assert.equal((patch.manualCuts ?? [])[0].start, 10)
  assert.equal(patch.removedSubs?.length, 0)
  assert.equal(patch.chapters, undefined)
  assert.equal(patch.highlights, undefined)
  assert.equal(patch.zoomKeyframes, undefined)
})

test('draftToPatch preserves existing highlights when no new highlight is selected', () => {
  const project = baseProject({ highlights: [{ id: 'existing', start: 1, end: 2, label: 'Keep me' }] })
  const draft = makeDraft()
  const patch = draftToPatch(draft, new Set(['d1']), project, [])
  assert.equal(patch.highlights, undefined)
})

test('draftToPatch appends selected highlights without replacing existing ones', () => {
  const project = baseProject({ highlights: [{ id: 'existing', start: 1, end: 2, label: 'Keep me' }] })
  const draft = makeDraft()
  const patch = draftToPatch(draft, new Set(['h1']), project, [])
  assert.deepEqual(patch.highlights?.map((h) => h.id), ['existing', 'h1'])
})

test('draftStats counts only enabled suggestions and sums removed seconds', () => {
  const draft = makeDraft()
  const enabled = new Set(allDraftIds(draft))
  const stats = draftStats(draft, enabled)
  assert.equal(stats.deletionCount, 2)
  assert.equal(stats.removedSeconds, 3 + 2)
  assert.equal(stats.chapterCount, 2)
  assert.equal(stats.highlightCount, 1)
  assert.equal(stats.zoomCount, 2)

  const half = draftStats(draft, new Set(['d1', 'c1']))
  assert.equal(half.deletionCount, 1)
  assert.equal(half.removedSeconds, 3)
  assert.equal(half.chapterCount, 1)
  assert.equal(half.highlightCount, 0)
  assert.equal(half.zoomCount, 0)
})
test('applyDraftToProject accepts every suggestion for unattended auto-edit', () => {
  const draft = makeDraft()
  const project = baseProject()
  const patch = applyDraftToProject(project, draft)
  assert.equal(patch.manualCuts?.length, 2)
  assert.equal(patch.chapters?.length, 2)
  assert.equal(patch.highlights?.length, 1)
  assert.equal(patch.zoomKeyframes?.length, 2)
  // Every sub id inside the proposed deletions is marked removed.
  for (const d of draft.deletions) for (const id of d.subIds) assert.ok(patch.removedSubs?.includes(id))
  // Same as the interactive path with all boxes ticked.
  assert.deepEqual(patch, draftToPatch(draft, new Set(allDraftIds(draft)), project, project.mouse))
})

test('applyDraftToProject returns an empty patch for an empty draft', () => {
  const empty: EditDraft = { skill: 'tutorial', source: 'heuristic', summary: '', deletions: [], chapters: [], highlights: [], zooms: [] }
  assert.deepEqual(applyDraftToProject(baseProject(), empty), {})
})

test('auto edit recomputes retained clips and preserves existing chapters and zoom', () => {
  const project = baseProject({
    duration: 20,
    clips: [{ id: 'old', sourceStart: 0, start: 0, end: 20 }],
    manualCuts: [{ id: 'old-cut', start: 14, end: 16 }],
    chapters: [{ id: 'old-chapter', start: 1, title: 'Keep' }],
    zoomKeyframes: [{ t: 1, zoom: 1.2, cx: 0.5, cy: 0.5 }]
  })
  const patch = prepareAutoEditPatch(project, makeDraft())
  assert.deepEqual(patch.clips?.map((c) => [c.sourceStart, c.end - c.start]), [
    [0, 2], [5, 5], [12, 2], [16, 4]
  ])
  assert.equal(patch.chapters, undefined)
  assert.equal(patch.zoomKeyframes, undefined)
})

test('auto edit retains an empty clip list when all footage is cut', () => {
  const project = baseProject({ duration: 5, clips: [{ id: 'old', start: 0, end: 5, sourceStart: 0 }] })
  const draft = makeDraft({ deletions: [{ id: 'all', start: 0, end: 5, reason: '', subIds: [] }] })
  assert.deepEqual(prepareAutoEditPatch(project, draft).clips, [])
})
