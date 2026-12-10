import "./App.css"
import logo from "./assets/reverbed-logo.png"
import SourcePanel from "./components/SourcePanel"
import windowControls from "./assets/window-controls.png"
import WaveformPanel from "./components/WaveformPanel"
import TransformPanel from "./components/TransformPanel"
import AmbiencePanel from "./components/AmbiencePanel"
import HistoryPanel from "./components/HistoryPanel"
import OutputPanel from "./components/OutputPanel"
import NowPlayingBar from "./components/NowPlayingBar"
import PresetsPanel from "./components/PresetsPanel"
import Taskbar from "./components/Taskbar"
import AccessGate from "./components/AccessGate"
import HelperDialog from "./components/HelperDialog"
import { apiUrl, cleanupTracks, getAccessCode, verifyAccessCode } from "./api"
import * as diary from "./diary"
import * as Tone from "tone"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

const HISTORY_LIMIT = 50

// StrictMode runs effects twice in development; the diary should only hear "app opened" once
let openedLogged = false

// the diary's clock, kept outside the component so React's linter doesn't mistake it for render work
const nowMs = () => Date.now()

// starting points; like history, presets only live for this session
const STARTER_PRESETS = [
  {
    id: "starter-slowed",
    name: "slowed + reverb",
    settings: { transformAmount: -30, speedAmount: 0, pitchAmount: 0, reverbAmount: 60, bassBoostAmount: 50, eqProfile: "Warm", stereoWidthAmount: 140 },
  },
  {
    id: "starter-nightcore",
    name: "nightcore",
    settings: { transformAmount: 30, speedAmount: 0, pitchAmount: 0, reverbAmount: 15, bassBoostAmount: 30, eqProfile: "Bright", stereoWidthAmount: 110 },
  },
  {
    id: "starter-underwater",
    name: "underwater",
    settings: { transformAmount: -15, speedAmount: 0, pitchAmount: -1, reverbAmount: 80, bassBoostAmount: 60, eqProfile: "Dark", stereoWidthAmount: 160 },
  },
]

function describeSettings(settings) {
  if (settings.transformAmount < 0) return "slowed"
  if (settings.transformAmount > 0) return "nightcore"

  return "custom"
}

function App() {
  const [audioUrl, setAudioUrl] = useState("")
  // read by the waveform's ready callback, which outlives the render it was created in
  const audioUrlRef = useRef("")

  useEffect(() => {
    audioUrlRef.current = audioUrl
  }, [audioUrl])
  const [history, setHistory] = useState([])
  // a code saved earlier in this tab counts; the server still checks it on every request
  const [unlocked, setUnlocked] = useState(() => Boolean(getAccessCode()))

  // a refresh or closed tab starts fresh, so delete this tab's files from the server
  const historyRef = useRef(history)

  useEffect(() => {
    historyRef.current = history
  }, [history])

  // a code remembered from earlier in this tab is re-checked, in case it was changed on the server
  useEffect(() => {
    const savedCode = getAccessCode()

    if (!savedCode) return

    verifyAccessCode(savedCode)
      .then((result) => setUnlocked(result.ok))
      .catch(() => { })
  }, [])

  useEffect(() => {
    function handlePageHide() {
      cleanupTracks(historyRef.current.map((track) => track.id))
    }

    window.addEventListener("pagehide", handlePageHide)

    return () => window.removeEventListener("pagehide", handlePageHide)
  }, [])
  const [activeTrackId, setActiveTrackId] = useState(null)
  // track ids picked with "play next", in the order they'll play
  const [queue, setQueue] = useState([])
  // shuffle: history (what "next" walks down) in a random order instead of load order; remembered on this computer
  const [shuffle, setShuffleState] = useState(() => localStorage.getItem("reverbed-shuffle") === "1")
  // every track gets a load-order number, so turning shuffle off can put history back the way it came in
  const loadCountRef = useRef(0)
  const [transformAmount, setTransformAmount] = useState(0)

  const [speedAmount, setSpeedAmount] = useState(0)
  const [pitchAmount, setPitchAmount] = useState(0)
  const [reverbAmount, setReverbAmount] = useState(35)
  const [bassBoostAmount, setBassBoostAmount] = useState(40)
  const [eqProfile, setEqProfile] = useState("Warm")
  const [stereoWidthAmount, setStereoWidthAmount] = useState(120)

  const [loop, setLoop] = useState(null)

  const [ambienceEnabled, setAmbienceEnabled] = useState(false)
  const [ambienceType, setAmbienceType] = useState("Light Rain")
  const [ambienceVolume, setAmbienceVolume] = useState(30)

  const [muted, setMuted] = useState(false)
  const [helperOpen, setHelperOpen] = useState(false)
  const [grainOn, setGrainOn] = useState(true)

  useEffect(() => {
    Tone.getDestination().mute = muted
  }, [muted])

  const controls = useMemo(() => ({
    transformAmount,
    speedAmount,
    pitchAmount,
    reverbAmount,
    bassBoostAmount,
    eqProfile,
    stereoWidthAmount,
  }), [transformAmount, speedAmount, pitchAmount, reverbAmount, bassBoostAmount, eqProfile, stereoWidthAmount])

  const [presets, setPresets] = useState(STARTER_PRESETS)

  // filled in by WaveformPanel so the now playing bar can reach the player
  const playerRef = useRef({})

  // ---------------------------------------------------------------- listening diary (see diary.js)
  // what's playing now, and how long it has actually been heard
  const listenRef = useRef(null)          // { id, name, ms, since, paused }
  const pauseTimerRef = useRef(0)
  const loopTimerRef = useRef(0)
  const seekTimerRef = useRef(0)
  const loggedControlsRef = useRef(controls)
  const controlsRef = useRef(controls)
  const ambienceRef = useRef({ on: ambienceEnabled, type: ambienceType, volume: ambienceVolume })

  useEffect(() => {
    controlsRef.current = controls
  }, [controls])

  function settingsNow() {
    return { ...controlsRef.current, ambience: ambienceRef.current.on ? ambienceRef.current.type : null }
  }

  function positionNow() {
    const wavesurfer = playerRef.current.getWaveSurfer?.()

    if (!wavesurfer) return { at: null, duration: null }

    return { at: Math.round(wavesurfer.getCurrentTime() * 100) / 100, duration: wavesurfer.getDuration() || null }
  }

  // close out the song that was playing: finished, skipped, or the tab closed
  function endListening(outcome) {
    const listen = listenRef.current

    if (!listen) return

    clearTimeout(pauseTimerRef.current)
    clearTimeout(loopTimerRef.current)
    finishLoop(outcome === "left" ? "left" : "song_changed")
    const ms = listen.ms + (listen.since ? nowMs() - listen.since : 0)
    const { at, duration } = positionNow()

    diary.log("end", {
      song: listen.id,
      name: listen.name,
      outcome,
      listened: Math.round(ms / 100) / 10,
      at: outcome === "finished" ? duration : at,
      pct: duration ? Math.round(((outcome === "finished" ? duration : at) / duration) * 100) : null,
      settings: settingsNow(),
    })
    listenRef.current = null
  }

  function handlePlayStateChange(playing) {
    const listen = listenRef.current

    if (!listen) return

    if (playing) {
      clearTimeout(pauseTimerRef.current)

      if (listen.paused) {
        listen.paused = false
        diary.log("resume", { song: listen.id, ...positionNow() })
      }

      if (!listen.since) listen.since = Date.now()
      return
    }

    if (listen.since) {
      listen.ms += Date.now() - listen.since
      listen.since = 0
    }

    // a pause that isn't really a pause (a song ending or switching) is followed right away by something else
    clearTimeout(pauseTimerRef.current)
    pauseTimerRef.current = setTimeout(() => {
      if (listenRef.current !== listen) return

      listen.paused = true
      diary.log("pause", { song: listen.id, ...positionNow() })
    }, 400)
  }

  function handleSeek(time) {
    const listen = listenRef.current

    if (!listen) return

    clearTimeout(seekTimerRef.current)
    seekTimerRef.current = setTimeout(() => {
      diary.log("seek", { song: listen.id, to: Math.round(time * 100) / 100 })
    }, 300)
  }

  // loops: one "loop" from first drag to clear, with every edge nudge in between, so the diary can tell
  // refining a loop until it's seamless apart from making a different loop (same events as the phone)
  const loopSessRef = useRef(null)   // { id, song, a, b, edits, startedAt, editedAt, repeats, repeatsHere }

  function finishLoop(ended) {
    const l = loopSessRef.current

    if (!l) return

    const now = Date.now()

    diary.log("loop_done", {
      song: l.song, loopId: l.id, a: l.a, b: l.b, length: Math.round((l.b - l.a) * 100) / 100,
      edits: l.edits, repeats: l.repeats + l.repeatsHere, repeatsFinal: l.repeatsHere,
      held: Math.round((now - l.startedAt) / 100) / 10, heldFinal: Math.round((now - l.editedAt) / 100) / 10,
      ended,
    })
    loopSessRef.current = null
  }

  function handleLoopWrap() {
    if (loopSessRef.current) loopSessRef.current.repeatsHere += 1
  }

  function handleLoopChange(nextLoop) {
    setLoop(nextLoop)
    clearTimeout(loopTimerRef.current)

    const listen = listenRef.current

    if (!listen) return

    // dragging a loop edge reports every step, so wait until it settles
    loopTimerRef.current = setTimeout(() => {
      if (!nextLoop) {
        finishLoop("cleared")
        return
      }

      const a = Math.round(nextLoop.start * 100) / 100
      const b = Math.round(nextLoop.end * 100) / 100
      const current = loopSessRef.current

      // a new drag that overlaps the current loop is a refinement of it; one elsewhere is a new loop
      if (current && (current.song !== listen.id || b <= current.a || a >= current.b)) finishLoop("replaced")

      const session = loopSessRef.current
      const now = Date.now()

      if (!session) {
        loopSessRef.current = { id: Math.random().toString(36).slice(2, 10), song: listen.id, a, b, edits: 0, startedAt: now, editedAt: now, repeats: 0, repeatsHere: 0 }
        diary.log("loop_set", { song: listen.id, loopId: loopSessRef.current.id, a, b, ...positionNow(), settings: settingsNow() })
        return
      }

      if (Math.abs(a - session.a) < 0.01 && Math.abs(b - session.b) < 0.01) return

      session.edits += 1
      diary.log("loop_adjust", {
        song: listen.id, loopId: session.id, edit: session.edits, a, b, from: { a: session.a, b: session.b },
        moved: Math.abs(a - session.a) > 0.01 && Math.abs(b - session.b) > 0.01 ? "both" : Math.abs(a - session.a) > 0.01 ? "start" : "end",
        repeatsBefore: session.repeatsHere, secondsBefore: Math.round((now - session.editedAt) / 100) / 10,
      })
      session.repeats += session.repeatsHere
      Object.assign(session, { a, b, repeatsHere: 0, editedAt: now })
    }, 600)
  }

  // effect changes: wait until a knob settles, then log each knob that moved
  useEffect(() => {
    const timer = setTimeout(() => {
      const before = loggedControlsRef.current

      for (const [knob, to] of Object.entries(controls)) {
        if (before[knob] !== to) {
          diary.log("effect", {
            song: listenRef.current?.id || null,
            knob,
            from: before[knob],
            to,
            ...positionNow(),
            playing: Boolean(listenRef.current?.since),
          })
        }
      }

      loggedControlsRef.current = controls
    }, 700)

    return () => clearTimeout(timer)
  }, [controls])

  // ambience is the laptop's extra: rain, waves... worth knowing what goes with what
  useEffect(() => {
    const before = ambienceRef.current
    const timer = setTimeout(() => {
      if (before.on !== ambienceEnabled || before.type !== ambienceType || before.volume !== ambienceVolume) {
        diary.log("ambience", { song: listenRef.current?.id || null, on: ambienceEnabled, type: ambienceType, volume: ambienceVolume })
      }

      ambienceRef.current = { on: ambienceEnabled, type: ambienceType, volume: ambienceVolume }
    }, 700)

    return () => clearTimeout(timer)
  }, [ambienceEnabled, ambienceType, ambienceVolume])

  useEffect(() => {
    if (!openedLogged) {
      openedLogged = true
      diary.log("app_open", {})
      // back the diary up to the cloud whenever there's a connection
      diary.cloud.start()
    }

    function handleVisibility() {
      diary.log(document.hidden ? "left_app" : "back_in_app", { playing: Boolean(listenRef.current?.since) })
    }

    function handleLeave() {
      endListening("left")
      diary.log("app_close", {})
    }

    document.addEventListener("visibilitychange", handleVisibility)
    window.addEventListener("pagehide", handleLeave)

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility)
      window.removeEventListener("pagehide", handleLeave)
    }
    // endListening only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // a preset counts as active while the controls still match it exactly
  const activePresetId = presets.find((preset) =>
    Object.entries(preset.settings).every(([key, value]) => controls[key] === value)
  )?.id

  function handleSavePreset() {
    const settings = { ...controls }
    diary.log("preset_save", { song: listenRef.current?.id || null, settings })
    const baseName = describeSettings(settings)
    const count = presets.filter((preset) => preset.name.startsWith(baseName)).length

    setPresets((previous) => [
      ...previous,
      {
        id: crypto.randomUUID(),
        name: count ? `${baseName} ${count + 1}` : baseName,
        settings,
      },
    ])
  }

  function handleApplyPreset(preset, logIt = true) {
    const { settings } = preset

    // a preset is one choice, not seven separate knob turns
    if (logIt) {
      diary.log("preset", { song: listenRef.current?.id || null, name: preset.name, settings, ...positionNow() })
    }

    loggedControlsRef.current = { ...loggedControlsRef.current, ...settings }

    setTransformAmount(settings.transformAmount)
    setSpeedAmount(settings.speedAmount)
    setPitchAmount(settings.pitchAmount)
    setReverbAmount(settings.reverbAmount)
    setBassBoostAmount(settings.bassBoostAmount)
    setEqProfile(settings.eqProfile)
    setStereoWidthAmount(settings.stereoWidthAmount)
  }

  function handleRenamePreset(id, name) {
    setPresets((previous) =>
      previous.map((preset) => (preset.id === id ? { ...preset, name } : preset))
    )
  }

  function handleResetEffects() {
    diary.log("original", { song: listenRef.current?.id || null, from: { ...controlsRef.current }, ...positionNow() })
    handleApplyPreset({
      settings: { transformAmount: 0, speedAmount: 0, pitchAmount: 0, reverbAmount: 35, bassBoostAmount: 40, eqProfile: "Warm", stereoWidthAmount: 120 },
    }, false)
  }

  function handleClearHistory() {
    endListening("cleared")
    diary.log("clear_history", { count: history.length })
    cleanupTracks(history.map((track) => track.id))
    setHistory([])
    setQueue([])
    setActiveTrackId(null)
    setAudioUrl("")
  }

  function handleRemovePreset(id) {
    setPresets((previous) => previous.filter((preset) => preset.id !== id))
  }

  const activeTrack = history.find((track) => track.id === activeTrackId)
  const activeIndex = history.findIndex((track) => track.id === activeTrackId)


  // scale the panels to fill the space between the now playing bar and the taskbar,
  // leaving the same margin on every side as the gap between panels
  const shellRef = useRef(null)

  useLayoutEffect(() => {
    const shell = shellRef.current
    const PANEL_GAP = 14
    let scale = 1

    function fitShell() {
      shell.style.setProperty("--center-extra", "0px")

      // offsetWidth/Height ignore transforms, so these are the unscaled sizes
      const width = shell.offsetWidth
      const height = shell.offsetHeight

      // frame PNGs carry transparent margins; find where the visible frames start and end
      const box = shell.getBoundingClientRect()
      const rect = (selector) => shell.querySelector(selector).getBoundingClientRect()
      const insetTop = (rect(".source-panel-image").top - box.top) / scale + 16
      const insetLeft = (rect(".source-panel-image").left - box.left) / scale + 21
      const insetRight = (box.right - rect(".ambience-frame").right) / scale + 32
      const insetBottom = (box.bottom - rect(".transform-frame-image").bottom) / scale + 41

      const visibleWidth = width - insetLeft - insetRight
      const visibleHeight = height - insetTop - insetBottom

      const regionTop = document.querySelector(".now-playing-bar-image").getBoundingClientRect().bottom
      const regionBottom = document.querySelector(".taskbar").getBoundingClientRect().top
      const regionHeight = regionBottom - regionTop
      const regionWidth = window.innerWidth

      // fit the height, then let the center column widen into whatever width is left
      scale = regionHeight / (visibleHeight + PANEL_GAP * 2)
      let extra = regionWidth / scale - PANEL_GAP * 2 - visibleWidth

      if (extra < 0) {
        scale = regionWidth / (visibleWidth + PANEL_GAP * 2)
        extra = 0
      }

      shell.style.setProperty("--center-extra", `${extra}px`)

      const x = (regionWidth - (visibleWidth + extra) * scale) / 2 - insetLeft * scale
      const y = regionTop + (regionHeight - visibleHeight * scale) / 2 - insetTop * scale

      shell.style.transform = `translate(${x}px, ${y}px) scale(${scale})`

      // line the logo up with the source panel's visible edge (the logo art has ~5px of its own margin)
      document.documentElement.style.setProperty("--shell-left", `${x + insetLeft * scale - 5}px`)
    }

    fitShell()

    // images loading (panels or the now playing bar above them) or the window resizing all change what fits;
    // fitting resizes the shell itself, so run it on the next frame instead of inside the observer callback
    let frame = 0

    function scheduleFit() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(fitShell)
    }

    const observer = new ResizeObserver(scheduleFit)
    observer.observe(shell)
    observer.observe(document.querySelector(".now-playing-bar"))
    window.addEventListener("resize", scheduleFit)

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener("resize", scheduleFit)
    }
  }, [])

  // starts a track right away, the way clicking a song works in a music app
  // how: tapped / next / previous / auto / import / folder; endedAs: what happened to the song before it
  function playTrack(track, how = "tapped", endedAs = "skipped") {
    // runs inside the click, so the browser lets the audio engine start
    Tone.start()

    endListening(listenRef.current?.id === track.id && endedAs === "skipped" ? "restarted" : endedAs)
    const queuedAt = queue.indexOf(track.id)
    diary.log("play", {
      song: track.id,
      name: track.name,
      how: queuedAt >= 0 && how !== "tapped" ? "queue" : how,
      from: track.source === "folder" ? "folder" : "history",
      historyIndex: history.findIndex((item) => item.id === track.id),
      historyLength: history.length,
      upNext: queue.length,
      shuffle,
      settings: settingsNow(),
    })
    listenRef.current = { id: track.id, name: track.name, ms: 0, since: 0, paused: false }

    setQueue((previous) => previous.filter((id) => id !== track.id))
    setActiveTrackId(track.id)

    if (track.audioUrl === audioUrl) {
      // already loaded (the only track repeating, or the current one clicked again)
      playerRef.current.getWaveSurfer?.()?.play()?.catch?.(() => { })
      return
    }

    playerRef.current.pendingPlay = true
    setAudioUrl(track.audioUrl)
  }

  function playTrackAt(index, how) {
    if (history[index]) playTrack(history[index], how)
  }

  // up next comes first; otherwise the next track down history, wrapping to the top
  function findNextTrack() {
    const queued = history.find((track) => track.id === queue[0])

    if (queued) return queued
    if (history.length === 0) return null

    return history[activeIndex < 0 ? 0 : (activeIndex + 1) % history.length]
  }

  // a random order (Fisher–Yates), so autoplay neighbours aren't just the folder's A–Z order
  function shuffled(list) {
    const out = [...list]

    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const swap = out[i]
      out[i] = out[j]
      out[j] = swap
    }

    return out
  }

  // on: the playing song moves to the top and everything below it is shuffled; off: back to load order
  function handleToggleShuffle() {
    const on = !shuffle
    setShuffleState(on)
    localStorage.setItem("reverbed-shuffle", on ? "1" : "0")

    let order
    if (on) {
      const playing = history.filter((track) => track.id === activeTrackId)
      order = [...playing, ...shuffled(history.filter((track) => track.id !== activeTrackId))]
    } else {
      order = [...history].sort((a, b) => (a.loadOrder ?? 0) - (b.loadOrder ?? 0))
    }

    setHistory(order)
    diary.log("shuffle", { on, scope: "history", order: order.map((track) => track.id) })
  }

  // folder tracks live on this computer, so only server-backed tracks count toward the limit
  function addToHistory(tracks) {
    let serverTracks = 0
    const kept = []
    const dropped = []

    // newer loads sit above older ones; inside one load, the order it came in
    const batch = ++loadCountRef.current
    tracks.forEach((track, i) => { track.loadOrder = -batch * 1e6 + i })

    for (const track of [...tracks, ...history]) {
      if (track.source === "folder" || ++serverTracks <= HISTORY_LIMIT) {
        kept.push(track)
      } else {
        dropped.push(track.id)
      }
    }

    // the oldest tracks fall off the list, so their files on the server can go too
    cleanupTracks(dropped)
    setHistory(kept)
    setQueue((previous) => previous.filter((id) => !dropped.includes(id)))
  }

  function handleTrackLoaded(data, source, link) {
    const track = {
      id: data.track_id,
      name: data.title || "untitled",
      // server tracks come back as a path; helper tracks are already a blob: url
      audioUrl: data.audio_url.startsWith("/") ? apiUrl(data.audio_url) : data.audio_url,
      source,
      link: link || null,
      savedAs: data.saved_as || null,
      addedAt: Date.now(),
    }

    diary.addSong(track)
    diary.log("import", { kind: source, song: track.id, name: track.name, link: track.link, savedAs: track.savedAs })
    addToHistory([track])
    // a new import starts playing as soon as it's ready
    playTrack(track, "import")
  }

  // a picked folder joins the top of history in folder order and starts from its first song
  // (with shuffle on: in a random order, starting from a random song)
  function handleFolderLoaded(items) {
    const loaded = items.map((item) => ({
      id: item.track_id,
      name: item.title,
      audioUrl: item.audio_url,
      source: "folder",
      addedAt: Date.now(),
    }))

    loaded.forEach(diary.addSong)
    diary.log("import", { kind: "folder", count: loaded.length, songs: loaded.map((track) => track.id) })
    addToHistory(loaded)
    const tracks = shuffle ? shuffled(loaded) : loaded
    if (shuffle) {
      // history shows the shuffled order; loadOrder still remembers the folder order for "shuffle off"
      setHistory((previous) => [...tracks, ...previous.slice(tracks.length)])
      diary.log("shuffle", { on: true, scope: "folder", order: tracks.map((track) => track.id) })
    }
    playTrack(tracks[0], "folder")
  }

  // when a track ends (with no loop set), play up next or the next one in history;
  // with only one track that just repeats it
  function handleTrackFinished() {
    const next = findNextTrack()

    if (next) playTrack(next, "auto", "finished")
    else endListening("finished")
  }

  function handleToggleQueue(id) {
    const track = history.find((item) => item.id === id)

    if (queue.includes(id)) {
      diary.log("queue_remove", { song: id, name: track?.name, position: queue.indexOf(id) })
    } else {
      diary.log("queue_add", { song: id, name: track?.name, mode: "next", position: queue.length, playing: listenRef.current?.id || null, ...positionNow() })
    }

    setQueue((previous) =>
      previous.includes(id) ? previous.filter((queued) => queued !== id) : [...previous, id]
    )
  }

  function handleRenameTrack(id, name) {
    diary.log("rename", { song: id, from: history.find((track) => track.id === id)?.name, to: name })
    diary.updateSong(id, { name, ...diary.splitName(name) })

    setHistory((previous) =>
      previous.map((track) => (track.id === id ? { ...track, name } : track))
    )
  }

  function handleTrackDuration(duration) {
    const playing = history.find((track) => track.audioUrl === audioUrlRef.current)

    if (playing) diary.updateSong(playing.id, { duration })

    setHistory((previous) =>
      previous.map((track) => (track.audioUrl === audioUrlRef.current ? { ...track, duration } : track))
    )
  }

  function handleRemoveTrack(id) {
    diary.log("remove", { song: id, name: history.find((track) => track.id === id)?.name })

    // the playing track's file stays until the tab closes, so playback doesn't cut out
    if (id !== activeTrackId) {
      cleanupTracks([id])
    }

    setHistory((previous) => previous.filter((track) => track.id !== id))
    setQueue((previous) => previous.filter((queued) => queued !== id))
  }

  return (
    <div className={`app ${grainOn ? "grain-on" : ""}`}>
      <img
        src={windowControls}
        alt="window controls"
        className="window-controls"
      />

      <AccessGate unlocked={unlocked} onUnlock={() => setUnlocked(true)} />
      <div className="title-bar">
        <img src={logo} alt="reverbed.exe logo" className="logo" />

        <div className="now-playing-slot">
          <NowPlayingBar
            playerRef={playerRef}
            track={activeTrack}
            controls={controls}
            canGoPrevious={activeIndex > 0}
            canGoNext={queue.length > 0 || (activeIndex >= 0 && activeIndex < history.length - 1)}
            onPrevious={() => playTrackAt(activeIndex - 1, "previous")}
            onNext={() => {
              const next = findNextTrack()

              if (next) playTrack(next, "next")
            }}
          />
        </div>
      </div>

      <main className="stage">
        <div className={`player-shell ${unlocked ? "" : "player-shell-locked"}`} ref={shellRef}>
          <div className="left-stack">
            <SourcePanel
              onTrackLoaded={handleTrackLoaded}
              onFolderLoaded={handleFolderLoaded}
              onNeedHelper={() => setHelperOpen(true)}
            />

            <HistoryPanel
              history={history}
              activeTrackId={activeTrackId}
              queue={queue}
              shuffle={shuffle}
              onToggleShuffle={handleToggleShuffle}
              onSelect={playTrack}
              onToggleQueue={handleToggleQueue}
              onRename={handleRenameTrack}
              onRemove={handleRemoveTrack}
            />
          </div>
          <div className="workspace-row">
            <div className="center-stack">
              <WaveformPanel
                audioUrl={audioUrl}
                transformAmount={transformAmount}
                speedAmount={speedAmount}
                pitchAmount={pitchAmount}
                reverbAmount={reverbAmount}
                bassBoostAmount={bassBoostAmount}
                eqProfile={eqProfile}
                stereoWidthAmount={stereoWidthAmount}
                onLoopChange={handleLoopChange}
                onPlayStateChange={handlePlayStateChange}
                onSeek={handleSeek}
                onLoopWrap={handleLoopWrap}
                onDurationKnown={handleTrackDuration}
                onFinish={handleTrackFinished}
                playerRef={playerRef}
              />

              <TransformPanel
                transformAmount={transformAmount}
                setTransformAmount={setTransformAmount}
                speedAmount={speedAmount}
                setSpeedAmount={setSpeedAmount}
                pitchAmount={pitchAmount}
                setPitchAmount={setPitchAmount}
                reverbAmount={reverbAmount}
                setReverbAmount={setReverbAmount}
                bassBoostAmount={bassBoostAmount}
                setBassBoostAmount={setBassBoostAmount}
                eqProfile={eqProfile}
                setEqProfile={setEqProfile}
                stereoWidthAmount={stereoWidthAmount}
                setStereoWidthAmount={setStereoWidthAmount}
              />
            </div>

            <div className="right-stack">
              <AmbiencePanel
                ambienceEnabled={ambienceEnabled}
                setAmbienceEnabled={setAmbienceEnabled}
                ambienceType={ambienceType}
                setAmbienceType={setAmbienceType}
                ambienceVolume={ambienceVolume}
                setAmbienceVolume={setAmbienceVolume}
                muted={muted}
              />

              <OutputPanel
                audioUrl={audioUrl}
                trackName={activeTrack?.name}
                  controls={controls}
                loop={loop}
                ambienceType={ambienceType}
                ambienceVolume={ambienceVolume}
              />

              <PresetsPanel
                presets={presets}
                activePresetId={activePresetId}
                onSave={handleSavePreset}
                onApply={handleApplyPreset}
                onRename={handleRenamePreset}
                onRemove={handleRemovePreset}
              />
            </div>
          </div>
        </div>
      </main>

      <Taskbar
        track={activeTrack}
        playerRef={playerRef}
        muted={muted}
        onToggleMute={() => {
          diary.log("mute", { on: !muted, song: listenRef.current?.id || null })
          setMuted(!muted)
        }}
        ambienceEnabled={ambienceEnabled}
        onToggleAmbience={() => setAmbienceEnabled(!ambienceEnabled)}
        onResetEffects={handleResetEffects}
        onClearHistory={handleClearHistory}
        grainOn={grainOn}
        onToggleGrain={() => setGrainOn(!grainOn)}
        onExportDiary={() => diary.exportJson()}
      />

      {helperOpen && <HelperDialog onClose={() => setHelperOpen(false)} />}
    </div >
  )
}

export default App