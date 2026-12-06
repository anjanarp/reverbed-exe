// The listening diary, same idea and event names as the phone app (reverbed-phone SPEC.md → "Listening diary").
// Everything is written in this browser first (IndexedDB), then backed up to Firestore by cloudSync.js
// (add-only: nobody can read it from the site). "export listening diary" in the start menu still downloads it.
//
// Every event gets: v, t (ms), session (a new one after 30 quiet minutes), seq (order within the session),
// where ("app" when the tab is showing, "away" when it's in the background), device ("laptop"), plus its own data.
// Songs are listed separately (the "songs" store) with what identifies them across devices:
// fingerprint = sha256 of the first 1 MiB of the file + its size (same as the phone), and the youtube link.

import { createCloudSync } from "./cloudSync"

const DB_NAME = "reverbed-diary"
const SESSION_GAP_MS = 30 * 60 * 1000
export const DIARY_VERSION = 1

let dbPromise = null

function openDb() {
    if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, 1)

            request.onupgradeneeded = () => {
                const db = request.result
                db.createObjectStore("events", { autoIncrement: true })
                db.createObjectStore("songs", { keyPath: "id" })
            }
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
        })
        // ask the browser not to clear the diary when space runs low
        navigator.storage?.persist?.().catch(() => { })
    }

    return dbPromise
}

function run(store, mode, action) {
    return openDb().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction(store, mode)
        const request = action(tx.objectStore(store))

        tx.oncomplete = () => resolve(request?.result)
        tx.onerror = () => reject(tx.error)
    }))
}

function loadState() {
    try {
        return JSON.parse(localStorage.getItem("reverbed-diary-state")) || { session: null, seq: 0, last: 0 }
    } catch {
        return { session: null, seq: 0, last: 0 }
    }
}

const state = loadState()
let chain = Promise.resolve()

function newSessionId(now) {
    const d = new Date(now)
    const pad = (n) => String(n).padStart(2, "0")

    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}-${Math.random().toString(36).slice(2, 6)}`
}

// Write an event. Fire-and-forget; writes happen in order.
export function log(type, data = {}) {
    const now = Date.now()

    if (!state.session || now - state.last > SESSION_GAP_MS) {
        state.session = newSessionId(now)
        state.seq = 0
    }

    state.seq += 1
    state.last = now

    try {
        localStorage.setItem("reverbed-diary-state", JSON.stringify(state))
    } catch { /* private mode: the session still works for this tab */ }

    const row = {
        v: DIARY_VERSION,
        t: now,
        session: state.session,
        seq: state.seq,
        where: document.hidden ? "away" : "app",
        device: "laptop",
        type,
        ...data,
    }

    chain = chain
        .then(() => run("events", "readwrite", (store) => store.add(row)))
        .catch((error) => console.warn("diary", error))

    return chain
}

// ---------------------------------------------------------------- songs

async function fingerprint(blob) {
    const head = await blob.slice(0, 1048576).arrayBuffer()
    const hash = await crypto.subtle.digest("SHA-256", head)

    return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

// "title - artist", split on the last " - " (titles can contain dashes), same as the phone
export function splitName(name) {
    const i = name.lastIndexOf(" - ")

    if (i <= 0) return { title: name, artist: "" }

    return { title: name.slice(0, i).trim(), artist: name.slice(i + 3).trim() }
}

function youtubeId(link) {
    try {
        const url = new URL(link)

        if (url.hostname.includes("youtu.be")) return url.pathname.slice(1)

        return url.searchParams.get("v") || url.pathname.split("/").pop() || null
    } catch {
        return null
    }
}

// Record a track the first time it shows up. The fingerprint is read in the background.
export function addSong(track) {
    const song = {
        id: track.id,
        name: track.name,
        ...splitName(track.name),
        source: track.source,
        link: track.link || null,
        savedAs: track.savedAs || null,
        youtubeId: track.link && !track.link.includes("soundcloud") ? youtubeId(track.link) : null,
        fp: null,
        size: null,
        duration: null,
        addedAt: track.addedAt || Date.now(),
    }

    run("songs", "readwrite", (store) => store.put(song)).catch(() => { })

    fetch(track.audioUrl)
        .then((response) => response.blob())
        .then(async (blob) => {
            song.fp = await fingerprint(blob)
            song.size = blob.size
            await run("songs", "readwrite", (store) => store.put(song))
        })
        .catch(() => { })
}

export function updateSong(id, changes) {
    run("songs", "readwrite", (store) => {
        const request = store.get(id)

        request.onsuccess = () => {
            if (request.result) store.put({ ...request.result, ...changes })
        }

        return request
    }).catch(() => { })
}

// ---------------------------------------------------------------- reading + export

export async function count() {
    await chain

    return run("events", "readonly", (store) => store.count())
}

export async function exportJson() {
    await chain

    const [events, songs] = await Promise.all([
        run("events", "readonly", (store) => store.getAll()),
        run("songs", "readonly", (store) => store.getAll()),
    ])

    log("diary_export", { events: events.length })

    const data = {
        exported: new Date().toISOString(),
        app: "reverbed-web",
        device: "laptop",
        diaryVersion: DIARY_VERSION,
        fingerprint: "sha256 of the first 1 MiB of the file, plus its size in bytes",
        songs,
        events,
    }

    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")
    const link = document.createElement("a")

    link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }))
    link.download = `reverbed-diary-laptop-${stamp}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60000)

    return events.length
}

// ---------------------------------------------------------------- cloud backup (Firestore, see cloudSync.js)
function readLocal(key) {
    try { return JSON.parse(localStorage.getItem(key)) } catch { return null }
}

function writeLocal(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* fine */ }
}

export const cloud = createCloudSync({
    device: "laptop",
    getDeviceId: async () => {
        let id = readLocal("reverbed-diary-device")
        if (!id) {
            id = `laptop-${crypto.randomUUID().slice(0, 8)}`
            writeLocal("reverbed-diary-device", id)
        }
        return id
    },
    readAfter: async (after, limit) => {
        await chain
        const range = IDBKeyRange.lowerBound(after, true)
        const [keys, rows] = await Promise.all([
            run("events", "readonly", (store) => store.getAllKeys(range, limit)),
            run("events", "readonly", (store) => store.getAll(range, limit)),
        ])
        return { keys, rows }
    },
    getCursor: async () => readLocal("reverbed-diary-cloud-cursor") || 0,
    setCursor: async (n) => writeLocal("reverbed-diary-cloud-cursor", n),
    readSongs: () => run("songs", "readonly", (store) => store.getAll()),
    getSongMarks: async () => readLocal("reverbed-diary-cloud-songs") || {},
    setSongMarks: async (marks) => writeLocal("reverbed-diary-cloud-songs", marks),
})
