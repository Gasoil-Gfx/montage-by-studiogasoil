// Tool catalog for the Montage MCP server. Each tool maps onto one automation command in the app.
'use strict';

const SECONDS = 'seconds on the timeline';
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });
const idList = description => ({
  anyOf: [{ type: 'array', items: { type: 'string' }, minItems: 1 }, { type: 'string' }],
  description,
});
const obj = (properties, required = [], extra = {}) => ({ type: 'object', properties, required, additionalProperties: false, ...extra });

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const PROPERTY_HELP = [
  'Property names by clip kind (same names get_project returns under "props"):',
  '• video/image clips: crop {l,t,r,b} (fractions 0–0.95 of the source), cropAspect ("free","16:9","9:16","1:1","4:3","4:5","3:4","21:9" — largest centered crop), scale (0.05–8, 1 = fit to frame), fit ("fit"|"fill"), x, y (pixel offset from center), opacity (0–1), fadeIn, fadeOut (seconds), xfade (seconds, 0–5: crossfade in from the clip that ends exactly where this one starts on the same track; 0 removes it).',
  '  motion: animated zoom/pan keyframes (overrides scale/x/y): [{time (timeline seconds), scale, x, y, ease}] or use focus instead of scale/x/y: {time, focus: {x, y, w, h} in SOURCE pixels, padding: 0.08} to zoom so that area fills the frame. ease (from this key to the next): "ease-in-out" (default), "linear", "ease-in", "ease-out". Hold a zoom by repeating the same values at two times. null removes the animation. Check with capture_frames.',
  '• text clips: text, style (preset: Classic, Bold Impact, Subtitle, Lime Tag, Gold Pop, Mint Pill, Clean Sans, Editorial), font ("Sans (Clean)","Impact (Bold)","Serif","Monospace","Trebuchet" or any CSS font family), size (px at project resolution), weight (100–900) or bold, italic, align (left|center|right), color, strokeColor, strokeWidth, shadow, bgEnabled, bgColor, bgOpacity, bgRadius, bgPadX, bgPadY, rotation (degrees), position ("center","top","bottom","left","right","top-left",…), x, y, opacity, fadeIn, fadeOut.',
  '• shape clips: shape (rect, circle, triangle, arrow, star, line, badge), w, h, fill, fillEnabled, strokeColor, strokeWidth, radius, rotation, lockRatio, fullFrame (true = cover the frame), position, x, y, opacity, fadeIn, fadeOut.',
  '• audio clips: volume (0–2, 1 = original), fadeIn, fadeOut.',
  'Colors are hex like "#ffcc00".',
].join('\n');

const r3 = v => Math.round(v * 1000) / 1000;

function text(obj) { return { type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }; }

function mapToClip(list, clip, startKey = 'start', endKey = 'end') {
  const out = [];
  for (const s of list) {
    const a = Math.max(s[startKey], clip.source_in), b = Math.min(s[endKey], clip.source_out);
    if (b - a <= 0.001) continue;
    out.push({ ...s, timeline_start: r3(clip.start + (a - clip.source_in)), timeline_end: r3(clip.start + (b - clip.source_in)) });
  }
  return out;
}

function buildTools(bridge) {
  const call = (method, params, opts) => bridge.call(method, params, opts);

  return [
    {
      name: 'status',
      title: 'Montage status',
      description: 'Start Montage (or connect to the open window) and report the app and current project: file, unsaved changes, resolution, fps, duration, track/clip counts, undo state and any export job. Also lists available text styles, fonts, shapes and export formats. Call this first.',
      inputSchema: obj({
        launch: bool('Start Montage if it is not running (default true).'),
        focus: bool('Bring the Montage window to the front.'),
      }),
      annotations: { ...RO, idempotentHint: false },
      handler: async ({ launch = true, focus = false }) => {
        const app = await bridge.ensure({ launch });
        if (!app) return { running: false, hint: 'Montage is not running. Call status with launch: true to start it.' };
        if (focus) await call('app.focus');
        const [project, catalog] = await Promise.all([call('project.summary'), call('catalog')]);
        return { running: true, app, project, catalog };
      },
    },
    {
      name: 'new_project',
      title: 'New project',
      description: 'Start a new empty project. Fails if the open project has unsaved changes unless discard_changes is true — ask the user before discarding their work. Resolution and fps default to the first imported video if not given.',
      inputSchema: obj({
        width: num('Frame width in pixels (even number), e.g. 1920 or 1080 for vertical.'),
        height: num('Frame height in pixels (even number).'),
        fps: num('Frames per second, e.g. 24, 25, 30, 60.'),
        discard_changes: bool('Throw away unsaved changes in the currently open project.'),
      }),
      annotations: DESTRUCTIVE,
      handler: a => call('project.new', a),
    },
    {
      name: 'open_project',
      title: 'Open project',
      description: 'Open a .montage project file. Fails if the open project has unsaved changes unless discard_changes is true.',
      inputSchema: obj({ path: str('Absolute path to a .montage file.'), discard_changes: bool('Throw away unsaved changes in the current project.') }, ['path']),
      annotations: DESTRUCTIVE,
      handler: a => call('project.open', a),
    },
    {
      name: 'save_project',
      title: 'Save project',
      description: 'Save the project as a .montage file (JSON referencing the media files by path). Without path, saves over the current file. Saving to a different existing file requires overwrite: true.',
      inputSchema: obj({ path: str('Absolute path; ".montage" is appended if missing.'), overwrite: bool('Allow replacing a different existing .montage file.') }),
      annotations: { ...EDIT, idempotentHint: true },
      handler: a => call('project.save', a),
    },
    {
      name: 'import_media',
      title: 'Import media',
      description: 'Import video, image or audio files into the project\'s media bin (probes duration, resolution, fps, codecs). Returns media ids for add_clip. With add_to_timeline: true each file is also appended to the end of the timeline (video with its linked audio). The first video added sets the project resolution/fps unless they were set explicitly.',
      inputSchema: obj({
        paths: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Absolute file paths.' },
        add_to_timeline: bool('Append each imported file to the end of the timeline.'),
      }, ['paths']),
      annotations: EDIT,
      handler: a => call('media.import', a, { timeoutMs: 300000 }),
    },
    {
      name: 'get_project',
      title: 'Get project timeline',
      description: 'Full project state: settings, tracks, media bin (ids, paths, durations, dimensions) and every clip with id, type (video/audio), kind (media/image/text/shape/audio), track, start/end/duration in seconds, source_in/source_out (part of the source used), linked_to (its linked audio/video partner) and props. Track 0 is the bottom video layer; higher video tracks draw on top.',
      inputSchema: obj({}),
      annotations: RO,
      handler: () => call('project.get'),
    },
    {
      name: 'add_clip',
      title: 'Add clip to timeline',
      description: `Place imported media on the timeline. Video files go on a video track with their audio linked on an audio track (overwriting whatever was there). Defaults: start = end of timeline (append), track 0, whole file. Use source_in/source_out (seconds into the source file) to use only part of it. For images, duration sets how long it shows (default 5s).`,
      inputSchema: obj({
        media_id: str('Media id from import_media or get_project.'),
        start: num(`Where the clip begins, in ${SECONDS}. Default: end of the timeline.`),
        track: num('Track index (0 = bottom). Missing tracks are created (max 5 per type).'),
        track_type: str('"video" (default for files with video) or "audio" (adds only the sound).', { enum: ['video', 'audio'] }),
        source_in: num('Start point inside the source file, seconds.'),
        source_out: num('End point inside the source file, seconds.'),
        duration: num('Length in seconds (alternative to source_out; for images, how long it shows).'),
      }, ['media_id']),
      annotations: EDIT,
      handler: a => call('clip.add', a),
    },
    {
      name: 'delete_range',
      title: 'Delete time range',
      description: 'Remove a section of the timeline across ALL tracks (video, audio, text, shapes) — e.g. remove 12.5–18s. With ripple (default true) everything after the range slides left so no gap remains; with ripple: false a gap is left. Pass several ranges at once (e.g. every silence) — they are merged and processed safely in one undo step. Linked audio/video stay in sync.',
      inputSchema: obj({
        start: num(`Range start, ${SECONDS}.`),
        end: num(`Range end, ${SECONDS}.`),
        ranges: {
          type: 'array', minItems: 1,
          description: 'Several ranges instead of start/end: [[start, end], …] or [{start, end}, …], timeline seconds.',
          items: { anyOf: [{ type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, obj({ start: num('start'), end: num('end') }, ['start', 'end'])] },
        },
        ripple: bool('Close the hole by shifting later material left (default true).'),
      }),
      annotations: EDIT,
      handler: a => call('timeline.cut', a),
    },
    {
      name: 'split_clips',
      title: 'Split clips',
      description: 'Cut clips in two at a time point (razor). Without clip_ids every clip under that time is split. Returns the new right-hand pieces.',
      inputSchema: obj({
        time: num(`Split point, ${SECONDS}.`),
        clip_ids: idList('Only split these clips (their linked partners too unless include_linked is false).'),
        include_linked: bool('Also split linked audio/video partners (default true).'),
      }, ['time']),
      annotations: EDIT,
      handler: a => call('clip.split', a),
    },
    {
      name: 'trim_clip',
      title: 'Trim clip',
      description: 'Shorten or extend a clip from either end. trim_start removes seconds from the head (the clip\'s start moves later, as when dragging the left edge); trim_end removes seconds from the tail. Negative values extend into unused source. duration sets the resulting length (trimming the tail). Linked partners with the same edge are trimmed too. Overlapped clips on the same track are overwritten.',
      inputSchema: obj({
        clip_id: str('Clip id.'),
        trim_start: num('Seconds to remove from the beginning (negative extends).'),
        trim_end: num('Seconds to remove from the end (negative extends).'),
        duration: num('Desired duration in seconds.'),
        include_linked: bool('Trim linked partners too (default true).'),
      }, ['clip_id']),
      annotations: EDIT,
      handler: a => call('clip.trim', a),
    },
    {
      name: 'move_clip',
      title: 'Move clip',
      description: 'Move a clip (and its linked partner) to a new start time and/or track. Anything it lands on in the destination track is overwritten, like dragging in the UI.',
      inputSchema: obj({
        clip_id: str('Clip id.'),
        start: num(`New start, ${SECONDS}.`),
        delta: num('Shift by this many seconds instead (negative = earlier).'),
        track: num('New track index for this clip\'s type.'),
        include_linked: bool('Move linked partners too (default true).'),
      }, ['clip_id']),
      annotations: EDIT,
      handler: a => call('clip.move', a),
    },
    {
      name: 'delete_clips',
      title: 'Delete clips',
      description: 'Delete clips (and their linked partners by default), leaving a gap. To remove a section and close the gap use delete_range; to close all gaps use close_gaps.',
      inputSchema: obj({ clip_ids: idList('Clip ids.'), include_linked: bool('Also delete linked partners (default true).') }, ['clip_ids']),
      annotations: DESTRUCTIVE,
      handler: a => call('clip.delete', a),
    },
    {
      name: 'set_clip_properties',
      title: 'Set clip properties',
      description: `Change look/sound of one or more clips: crop, scale, position, opacity, fades, volume, text content and styling, shape styling.\n${PROPERTY_HELP}`,
      inputSchema: obj({
        clip_ids: idList('Clip id(s) to change.'),
        properties: { type: 'object', description: 'Properties to set (see description).', additionalProperties: true },
      }, ['clip_ids', 'properties']),
      annotations: EDIT,
      handler: a => call('clip.set', a),
    },
    {
      name: 'add_text',
      title: 'Add text layer',
      description: `Add a text/title layer. It goes on the lowest video track that is free above the footage at that time (a new track is added if needed) unless track is given. Defaults: start = playhead, duration 5s, white bold centered text. Use properties for style/position (e.g. {"style":"Subtitle","position":"bottom"}).\n${PROPERTY_HELP}`,
      inputSchema: obj({
        text: str('The text. Use \\n for line breaks.'),
        start: num(`Start, ${SECONDS}.`),
        duration: num('Seconds on screen (default 5).'),
        track: num('Video track index to place it on.'),
        properties: { type: 'object', description: 'Text properties (see description).', additionalProperties: true },
      }, ['text']),
      annotations: EDIT,
      handler: a => call('clip.add_text', a),
    },
    {
      name: 'add_shape',
      title: 'Add shape layer',
      description: `Add a shape layer (rect, circle, triangle, arrow, star, line, badge) — useful for lower-third bars, highlights, arrows, color overlays (fullFrame + opacity). Placement rules as add_text.\n${PROPERTY_HELP}`,
      inputSchema: obj({
        shape: str('Shape preset.', { enum: ['rect', 'circle', 'triangle', 'arrow', 'star', 'line', 'badge'] }),
        start: num(`Start, ${SECONDS}.`),
        duration: num('Seconds on screen (default 5).'),
        track: num('Video track index.'),
        properties: { type: 'object', description: 'Shape properties (see description).', additionalProperties: true },
      }, ['shape']),
      annotations: EDIT,
      handler: a => call('clip.add_shape', a),
    },
    {
      name: 'link_clips',
      title: 'Link / unlink clips',
      description: 'Unlink a video clip from its audio so they can be edited separately, or link exactly one video and one audio clip so they move and cut together.',
      inputSchema: obj({ action: str('link or unlink', { enum: ['link', 'unlink'] }), clip_ids: idList('Clip ids.') }, ['action', 'clip_ids']),
      annotations: EDIT,
      handler: a => call('clip.link', a),
    },
    {
      name: 'close_gaps',
      title: 'Close gaps',
      description: 'Slide everything left to remove empty gaps on the timeline (including a gap at the start). Needed for lossless export after deleting clips.',
      inputSchema: obj({}),
      annotations: EDIT,
      handler: () => call('timeline.close_gaps'),
    },
    {
      name: 'manage_tracks',
      title: 'Manage tracks',
      description: 'Add a track, remove an empty track, or hide a video track / mute an audio track (hidden and muted tracks are left out of the export).',
      inputSchema: obj({
        action: str('add, remove or set', { enum: ['add', 'remove', 'set'] }),
        type: str('video or audio', { enum: ['video', 'audio'] }),
        index: num('Track index (for remove/set).'),
        hidden: bool('Hide a video track (set).'),
        muted: bool('Mute an audio track (set).'),
      }, ['action', 'type']),
      annotations: EDIT,
      handler: a => call('tracks.manage', a),
    },
    {
      name: 'set_project_settings',
      title: 'Project settings',
      description: 'Change the output resolution and/or frame rate (e.g. 1080x1920 for vertical video). Clips keep their scale relative to the frame; use set_clip_properties fit/cropAspect to reframe.',
      inputSchema: obj({ width: num('Width in pixels.'), height: num('Height in pixels.'), fps: num('Frames per second.') }),
      annotations: EDIT,
      handler: a => call('project.settings', a),
    },
    {
      name: 'history',
      title: 'Undo / redo',
      description: 'Undo or redo edits. Every tool call that changes the project is exactly one undo step (the user can also press Ctrl+Z in the app).',
      inputSchema: obj({ action: str('undo or redo', { enum: ['undo', 'redo'] }), steps: num('How many steps (default 1).') }, ['action']),
      annotations: EDIT,
      handler: ({ action, steps }) => call(action === 'redo' ? 'history.redo' : 'history.undo', { steps }),
    },
    {
      name: 'seek',
      title: 'Move playhead / select',
      description: 'Move the playhead and/or select clips in the app so the user sees what you are talking about. Optionally zoom the timeline to fit.',
      inputSchema: obj({
        time: num(`Playhead position, ${SECONDS}.`),
        select: idList('Clip ids to select (empty list clears).'),
        zoom_to_fit: bool('Zoom the timeline to show everything.'),
      }),
      annotations: { ...EDIT, idempotentHint: true },
      handler: a => call('view.set', a),
    },
    {
      name: 'capture_frames',
      title: 'Look at frames',
      description: 'Render what the final video looks like at one or more timeline times (all visible layers composited: footage, crop/scale, text, shapes, opacity/fades) and return them as images. Use it to check framing, titles and cuts. Up to 12 times per call.',
      inputSchema: obj({
        time: num(`One time, ${SECONDS} (default: playhead).`),
        times: { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: 12, description: 'Several times (seconds).' },
        width: num('Image width in pixels (64–1920, default 960).'),
        quality: num('JPEG quality 0.3–1 (default 0.85).'),
      }),
      annotations: { ...RO, idempotentHint: false },
      handler: async a => {
        const { frames } = await call('frame.capture', a, { timeoutMs: 180000 });
        const content = [];
        for (const f of frames) {
          const { data, mimeType, ...meta } = f;
          content.push(text(meta));
          content.push({ type: 'image', data, mimeType });
        }
        return { content };
      },
    },
    {
      name: 'screenshot_app',
      title: 'Screenshot Montage window',
      description: 'Screenshot the whole Montage window (media bin, preview, inspector, timeline) to see the UI as the user sees it.',
      inputSchema: obj({ max_width: num('Downscale to at most this width (default 1600).') }),
      annotations: { ...RO, idempotentHint: false },
      handler: async ({ max_width }) => {
        const s = await call('app.screenshot', { maxWidth: max_width });
        return { content: [text({ width: s.width, height: s.height }), { type: 'image', data: s.data, mimeType: s.mimeType }] };
      },
    },
    {
      name: 'analyze_media',
      title: 'Analyze media',
      description: 'Inspect a media file with FFmpeg: duration, streams, codecs, bitrates, and optionally detect silences (with mean/max loudness) and scene cuts. Give clip_id to analyze the part of the source a timeline clip uses — results then include timeline_start/timeline_end, ready to pass to delete_range (e.g. to remove silences). Analysis reads the whole file and can take a while for long media.',
      inputSchema: obj({
        clip_id: str('Analyze the source of this timeline clip and map results to timeline time.'),
        media_id: str('Analyze an imported media item.'),
        path: str('Analyze any file by absolute path (no import needed).'),
        silence: {
          anyOf: [{ type: 'boolean' }, obj({ noise_db: num('Silence threshold in dBFS (default -35; use -30 for noisy rooms, -45 for quiet).'), min_duration: num('Shortest silence to report, seconds (default 0.5).') })],
          description: 'Detect silent stretches. true or {noise_db, min_duration}.',
        },
        scenes: {
          anyOf: [{ type: 'boolean' }, obj({ threshold: num('Scene change sensitivity 0.05–0.95 (default 0.3; lower finds more).') })],
          description: 'Detect hard scene cuts. true or {threshold}.',
        },
      }),
      annotations: RO,
      handler: async ({ clip_id, media_id, path: filePath, silence, scenes }) => {
        let clip = null;
        let target = filePath;
        if (clip_id || media_id) {
          const proj = await call('project.get');
          if (clip_id) {
            clip = proj.clips.find(c => c.id === clip_id);
            if (!clip) throw new Error(`No clip with id "${clip_id}"`);
            if (!clip.media_id) throw new Error('That clip is a text/shape layer, not media');
            media_id = clip.media_id;
          }
          const m = proj.media.find(x => x.id === media_id);
          if (!m) throw new Error(`No media with id "${media_id}"`);
          target = m.path;
        }
        if (!target) throw new Error('Pass clip_id, media_id or path');
        const params = { path: target };
        if (silence) params.silence = typeof silence === 'object'
          ? { noiseDb: silence.noise_db ?? -35, minDuration: silence.min_duration ?? 0.5 }
          : { noiseDb: -35, minDuration: 0.5 };
        if (scenes) params.scenes = { threshold: typeof scenes === 'object' && scenes.threshold !== undefined ? scenes.threshold : 0.3 };
        const info = await call('media.probe', { path: target });
        const res = (silence || scenes) ? await call('media.analyze', params, { timeoutMs: 30 * 60000, serialize: false }) : {};
        const out = { file: info, ...res };
        delete out.path; delete out.duration; delete out.hasVideo; delete out.hasAudio;
        delete out.file.url;
        if (clip) {
          out.clip = { id: clip.id, start: clip.start, end: clip.end, source_in: clip.source_in, source_out: clip.source_out };
          if (out.silences) out.silences = mapToClip(out.silences, clip);
          if (out.scenes) {
            out.scenes = out.scenes
              .filter(s => s.time > clip.source_in && s.time < clip.source_out)
              .map(s => ({ ...s, timeline_time: r3(clip.start + (s.time - clip.source_in)) }));
          }
        }
        return out;
      },
    },
    {
      name: 'export_video',
      title: 'Export video',
      description: [
        'Render the timeline to a file with FFmpeg.',
        'mode "auto" (default) = Montage\'s "Same as input": lossless stream copy when only cuts/trims were made on a single source (fast, keyframe-aligned cuts), otherwise re-encode matching the source resolution/fps/bitrate.',
        '"copy" forces lossless (fails with the reason if not possible), "match" forces a frame-exact re-encode at source quality, "custom" uses format (mp4, mov, mkv, webm, mp3, wav) and quality (high, standard, small).',
        'Use dry_run: true to see which method will be used. The output extension must match the format. Waits up to wait_seconds (default 30) and then returns; poll export_status for longer exports.',
      ].join(' '),
      inputSchema: obj({
        path: str('Absolute output path. The extension is added if missing.'),
        mode: str('auto, copy, match or custom', { enum: ['auto', 'copy', 'match', 'custom'] }),
        format: str('custom mode: mp4, mov, mkv, webm, mp3 or wav', { enum: ['mp4', 'mov', 'mkv', 'webm', 'mp3', 'wav'] }),
        quality: str('custom mode: high, standard or small', { enum: ['high', 'standard', 'small'] }),
        frame_exact: bool('auto mode: re-encode for frame-exact cuts instead of keyframe-aligned copy.'),
        close_gaps: bool('Close timeline gaps first (needed for lossless copy after deletions).'),
        overwrite: bool('Replace an existing file at path.'),
        dry_run: bool('Only report the export method/format; do not render.'),
        wait_seconds: num('How long to wait for completion before returning (0–600, default 30).'),
      }),
      annotations: { ...EDIT, openWorldHint: false },
      handler: async (a, ctx) => {
        const { wait_seconds: waitArg, ...params } = a;
        const started = await call('export.start', params);
        if (started.dry_run) return started;
        const wait = Math.min(600, Math.max(0, waitArg === undefined ? 30 : Number(waitArg) || 0));
        const job = await waitForExport(call, wait, ctx);
        return { ...started, job: await withVerification(call, job) };
      },
    },
    {
      name: 'export_status',
      title: 'Export status',
      description: 'Progress of the current/last export (status running|done|failed|canceled, progress 0–1). Waits up to wait_seconds for it to finish. When done, the output file is probed so you can confirm duration and streams.',
      inputSchema: obj({ wait_seconds: num('Wait up to this long for completion (0–600, default 20).') }),
      annotations: RO,
      handler: async ({ wait_seconds }, ctx) => {
        const wait = Math.min(600, Math.max(0, wait_seconds === undefined ? 20 : Number(wait_seconds) || 0));
        const job = await waitForExport(call, wait, ctx);
        return { job: await withVerification(call, job) };
      },
    },
    {
      name: 'quit_app',
      title: 'Quit Montage',
      description: 'Close the Montage app. Refuses when there are unsaved changes unless discard_changes is true (ask the user first). Usually unnecessary — leave Montage open for the user.',
      inputSchema: obj({ discard_changes: bool('Quit even though the project has unsaved changes.') }),
      annotations: DESTRUCTIVE,
      handler: async ({ discard_changes }) => {
        const r = await call('app.quit', { discard_changes: discard_changes === true });
        bridge.conn = null;
        return r;
      },
    },
    {
      name: 'cancel_export',
      title: 'Cancel export',
      description: 'Stop the running export and delete its partial output file.',
      inputSchema: obj({}),
      annotations: DESTRUCTIVE,
      handler: () => call('export.cancel', {}, { serialize: false }),
    },
  ];
}

async function waitForExport(call, waitSeconds, ctx) {
  const until = Date.now() + waitSeconds * 1000;
  for (;;) {
    const left = Math.max(0, Math.min(20, (until - Date.now()) / 1000));
    const { job } = await call('export.status', { wait_seconds: left }, { serialize: false, timeoutMs: 60000 });
    if (!job) return null;
    if (job.status !== 'running' || Date.now() >= until || (ctx && ctx.isCancelled())) {
      if (job.status === 'running') job.hint = 'Still rendering — call export_status to keep waiting.';
      return job;
    }
    if (ctx) ctx.progress(Math.round(job.progress * 100), 100, `Exporting… ${Math.round(job.progress * 100)}%`);
  }
}

async function withVerification(call, job) {
  if (!job || job.status !== 'done') return job;
  try {
    const p = await call('media.probe', { path: job.path }, { serialize: false });
    job.output = { duration: r3(p.duration), width: p.width || null, height: p.height || null, fps: p.hasVideo ? r3(p.fps) : null, vcodec: p.vcodec, acodec: p.acodec };
  } catch (e) {
    job.output = { error: `Could not probe output: ${e.message}` };
  }
  return job;
}

module.exports = { buildTools };
