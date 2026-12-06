// local files are played straight from the visitor's computer, so they never hit the
// server's upload limit. only formats the browser can't decode fall back to /upload.

// cloud run refuses request bodies over 32MB before they reach the backend (and without
// CORS headers, so the browser only says "failed to fetch"); leave room for form overhead
export const SERVER_UPLOAD_MB = 31

// the player and export both decode with web audio, so make sure decodeAudioData accepts it
async function canDecode(file) {
    // an offline context decodes without needing a user gesture first
    const context = new OfflineAudioContext(1, 1, 44100)
    const buffer = await context.decodeAudioData(await file.arrayBuffer())

    return buffer.duration > 0
}

// resolves to a track for onTrackLoaded, or null when the browser can't decode the file
export async function loadLocally(file) {
    if (!(await canDecode(file).catch(() => false))) {
        return null
    }

    return {
        track_id: crypto.randomUUID(),
        status: "uploaded",
        title: file.name.replace(/\.[^.]+$/, "") || "untitled",
        audio_url: URL.createObjectURL(file),
    }
}

// audio the browser plays natively; anything else in the folder (cover art, .DS_Store) is skipped
const AUDIO_FILE = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus)$/i

// a picked folder becomes tracks in the same order Finder shows them, subfolders included.
// nothing is uploaded or decoded up front, so a big folder loads instantly
export function tracksFromFolder(files) {
    const path = (file) => file.webkitRelativePath || file.name

    return Array.from(files)
        // macOS leaves "._song.mp3" shadow files on some drives (but keep songs like "...the make up")
        .filter((file) => !file.name.startsWith("._") && AUDIO_FILE.test(file.name))
        .sort((a, b) => path(a).localeCompare(path(b), undefined, { numeric: true, sensitivity: "base" }))
        .map((file) => ({
            track_id: crypto.randomUUID(),
            title: file.name.replace(/\.[^.]+$/, "") || "untitled",
            audio_url: URL.createObjectURL(file),
        }))
}
