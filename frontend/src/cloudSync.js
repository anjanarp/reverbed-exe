// Backs the listening diary up to Firestore (project reverbed-exe). The SAME file is used by the phone app
// (reverbed-phone/app/src/lib/cloudSync.js) and the laptop site (reverbed-exe/frontend/src/cloudSync.js):
// change one, copy it to the other.
//
// How it works: every event is written on the device first (works offline). This uploads whatever is new,
// in batches, whenever it can: on open, every minute while open, when the connection comes back, and when
// the app goes to the background. It remembers the last uploaded event number, so nothing is sent twice.
//
// Firestore layout (rules in reverbed-phone/app/firestore.rules: add-only, nobody can read from outside):
//   diary/<deviceId>-<n>        one event; n = its number on that device
//   songs/<deviceId>-<songId>   the song's name, fingerprint, link, length, playlists (updated on rename)
// The Mac reads it all with the owner's Google login: reverbed-phone/tools/pull_diary.py

const PROJECT = "projects/reverbed-exe/databases/(default)/documents"
const COMMIT_URL = `https://firestore.googleapis.com/v1/${PROJECT}:commit`
const CREATE_URL = (collection, id) => `https://firestore.googleapis.com/v1/${PROJECT}/${collection}?documentId=${encodeURIComponent(id)}`
const BATCH = 200
const EVERY_MS = 60 * 1000

// ---------------------------------------------------------------- Firestore's typed JSON
function toValue(v) {
    if (v === null || v === undefined) return { nullValue: null }
    if (typeof v === "boolean") return { booleanValue: v }
    if (typeof v === "number") {
        if (!Number.isFinite(v)) return { nullValue: null }
        return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }
    }
    if (typeof v === "string") return { stringValue: v }
    if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } }
    if (typeof v === "object") return { mapValue: { fields: toFields(v) } }
    return { stringValue: String(v) }
}

function toFields(obj) {
    const fields = {}
    for (const [k, v] of Object.entries(obj)) if (v !== undefined) fields[k] = toValue(v)
    return fields
}

// small string hash, to notice when a song's details changed
function hash(text) {
    let h = 5381
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0
    return h
}

async function post(url, body, keepalive) {
    const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        keepalive: Boolean(keepalive),
    })
    const data = await response.json().catch(() => ({}))
    return { ok: response.ok, status: data?.error?.status || null, data }
}

export function createCloudSync(options) {
    const { device, getDeviceId, readAfter, getCursor, setCursor, readSongs, getSongMarks, setSongMarks } = options
    let running = null
    let timer = 0
    const status = { lastSyncAt: 0, lastError: null, uploaded: 0 }
    const listeners = new Set()

    function report(change) {
        Object.assign(status, change)
        for (const fn of listeners) fn({ ...status })
    }

    async function uploadEvents(deviceId, keepalive) {
        for (;;) {
            const cursor = (await getCursor()) || 0
            const { keys, rows } = await readAfter(cursor, BATCH)
            if (!keys.length) return

            const docs = keys.map((key, i) => ({ id: `${deviceId}-${key}`, fields: toFields({ ...rows[i], device, deviceId, n: key }) }))
            const result = await post(COMMIT_URL, {
                writes: docs.map((d) => ({
                    update: { name: `${PROJECT}/diary/${d.id}`, fields: d.fields },
                    currentDocument: { exists: false },
                })),
            }, keepalive && docs.length < 40)

            if (!result.ok) {
                if (result.status !== "ALREADY_EXISTS" && result.status !== "PERMISSION_DENIED") throw new Error(result.status || "offline")
                // some of these went up before (an upload cut off halfway), or one is malformed:
                // send them one at a time and skip the ones that are already there or refused
                for (const d of docs) {
                    const one = await post(CREATE_URL("diary", d.id), { fields: d.fields })
                    if (!one.ok && one.status !== "ALREADY_EXISTS" && one.status !== "PERMISSION_DENIED") throw new Error(one.status || "offline")
                }
            }

            await setCursor(keys[keys.length - 1])
            report({ uploaded: status.uploaded + keys.length })
            if (keys.length < BATCH) return
        }
    }

    async function uploadSongs(deviceId) {
        const songs = await readSongs()
        const marks = (await getSongMarks()) || {}
        const changed = []

        for (const song of songs) {
            const h = hash(JSON.stringify(song))
            if (marks[song.id] !== h) changed.push({ song, h })
        }

        for (let i = 0; i < changed.length; i += BATCH) {
            const part = changed.slice(i, i + BATCH)
            const result = await post(COMMIT_URL, {
                writes: part.map(({ song }) => ({
                    update: { name: `${PROJECT}/songs/${deviceId}-${song.id}`, fields: toFields({ ...song, device, deviceId }) },
                })),
            })
            if (!result.ok) throw new Error(result.status || "offline")
            for (const { song, h } of part) marks[song.id] = h
            await setSongMarks(marks)
        }
    }

    // upload everything new; safe to call any time, overlapping calls share one run
    function sync({ keepalive = false } = {}) {
        if (running) return running
        if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve(false)
        // test copies running on the Mac (localhost) never upload, so test listening can't mix into the real diary
        if (/^(localhost|127\.|\[::1\])/.test(location.hostname)) return Promise.resolve(false)

        running = (async () => {
            try {
                const deviceId = await getDeviceId()
                await uploadEvents(deviceId, keepalive)
                if (!keepalive) await uploadSongs(deviceId)
                report({ lastSyncAt: Date.now(), lastError: null })
                return true
            } catch (error) {
                report({ lastError: String(error.message || error) })
                return false
            } finally {
                running = null
            }
        })()

        return running
    }

    function start() {
        if (timer) return
        sync()
        timer = setInterval(() => { if (!document.hidden) sync() }, EVERY_MS)
        window.addEventListener("online", () => sync())
        document.addEventListener("visibilitychange", () => sync({ keepalive: document.hidden }))
    }

    return {
        sync,
        start,
        status: () => ({ ...status }),
        onStatus: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    }
}
