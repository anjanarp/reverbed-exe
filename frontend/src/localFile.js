// local files are played straight from the visitor's computer, so they never hit the
// server's upload limit. only formats the browser can't decode fall back to /upload.

export const MAX_TRACK_MINUTES = 15

// cloud run refuses request bodies over 32MB before they reach the backend (and without
// CORS headers, so the browser only says "failed to fetch"); leave room for form overhead
export const SERVER_UPLOAD_MB = 31

export class TooLongError extends Error {}

// reads just the header to get the length, so a huge file isn't decoded only to be rejected
function readDuration(url) {
    return new Promise((resolve, reject) => {
        const media = document.createElement("audio")

        media.preload = "metadata"
        media.onloadedmetadata = () => resolve(media.duration)
        media.onerror = () => reject(new Error("can't read metadata"))
        media.src = url
    })
}

// the player and export both decode with web audio, so being playable in an <audio>
// tag isn't enough; make sure decodeAudioData accepts it too
async function canDecode(file) {
    // an offline context decodes without needing a user gesture first
    const context = new OfflineAudioContext(1, 1, 44100)
    const buffer = await context.decodeAudioData(await file.arrayBuffer())

    return buffer.duration
}

// resolves to a track for onTrackLoaded, or null when the browser can't decode the file
export async function loadLocally(file) {
    const url = URL.createObjectURL(file)

    try {
        let duration = await readDuration(url).catch(() => null)

        // some containers report Infinity/NaN until fully read
        if (duration && Number.isFinite(duration) && duration > MAX_TRACK_MINUTES * 60) {
            throw new TooLongError(`${MAX_TRACK_MINUTES} minute max`)
        }

        duration = await canDecode(file)

        if (!duration) {
            throw new Error("no audio")
        }

        if (duration > MAX_TRACK_MINUTES * 60) {
            throw new TooLongError(`${MAX_TRACK_MINUTES} minute max`)
        }
    } catch (error) {
        URL.revokeObjectURL(url)

        if (error instanceof TooLongError) throw error

        return null
    }

    return {
        track_id: crypto.randomUUID(),
        status: "uploaded",
        title: file.name.replace(/\.[^.]+$/, "") || "untitled",
        audio_url: url,
    }
}
