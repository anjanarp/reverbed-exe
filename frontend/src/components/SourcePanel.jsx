import sourceWindow from "../assets/source-window.png"
import planetIcon from "../assets/planet-icon.png"

import { useState } from "react"
import * as Tone from "tone"

import { apiFetch } from "../api"
import { helperAvailable, importViaHelper } from "../helper"
import { loadLocally, SERVER_UPLOAD_MB, tracksFromFolder } from "../localFile"

function isSoundCloud(url) {
    try {
        return new URL(url.trim()).hostname.toLowerCase().endsWith("soundcloud.com")
    } catch {
        return false
    }
}

function SourcePanel({ onTrackLoaded, onFolderLoaded, onNeedHelper }) {

    const [youtubeUrl, setYoutubeUrl] = useState("")
    const [status, setStatus] = useState("")
    return (
        <section className="source-panel-image-wrapper">

            <div className="source-window-container">

                <img
                    src={sourceWindow}
                    alt="source window"
                    className="source-panel-image"
                />

                <div className="youtube-section">

                    <p className="youtube-label">
                        YouTube / SoundCloud URL
                    </p>

                    <input
                        className="youtube-input"
                        placeholder="paste a link..."
                        value={youtubeUrl}
                        onChange={(event) => setYoutubeUrl(event.target.value)}
                    />

                    <button
                        className="import-button"
                        onClick={async () => {
                            // wake the audio engine while this click still counts as a gesture
                            Tone.start()
                            setStatus("importing...")

                            try {
                                const soundcloud = isSoundCloud(youtubeUrl)

                                // youtube blocks the cloud server, so prefer the visitor's own computer;
                                // soundcloud doesn't, so it always goes straight to the server
                                if (!soundcloud && await helperAvailable()) {
                                    setStatus("importing via your computer...")
                                    const fromHelper = await importViaHelper(youtubeUrl)
                                    onTrackLoaded(fromHelper, "youtube", youtubeUrl.trim())
                                    setStatus(fromHelper.saved_as ? "downloaded + saved ♡" : "downloaded ♡")
                                    return
                                }

                                // the local dev server can still reach youtube directly
                                if (!soundcloud && import.meta.env.PROD) {
                                    setStatus("youtube needs the helper ♡")
                                    onNeedHelper()
                                    return
                                }

                                const data = await apiFetch("/download", {
                                    method: "POST",
                                    headers: {
                                        "Content-Type": "application/json",
                                    },
                                    body: JSON.stringify({
                                        url: youtubeUrl,
                                    }),
                                })

                                onTrackLoaded(data, soundcloud ? "soundcloud" : "youtube", youtubeUrl.trim())

                                setStatus("downloaded ♡")
                            } catch (error) {
                                setStatus(error.message)
                            }
                        }}
                    >
                        ✦   IMPORT   ☆
                    </button>

                    <img
                        src={planetIcon}
                        alt="planet icon"
                        className="planet-icon"
                    />

                    <p className="import-status">
                        {status}
                    </p>

                    <div className="upload-section">

                        <div className="divider-row">
                            <div className="divider-line"></div>

                            <p className="divider-text">
                                or
                            </p>

                            <div className="divider-line"></div>
                        </div>

                        <label
                            htmlFor="file-upload"
                            className="upload-button"
                            // wake the audio engine now; by the time a file is picked and checked
                            // the click no longer counts and the browser keeps audio muted
                            onClick={() => Tone.start()}
                        >
                            ✦      UPLOAD LOCAL FILE      ☆
                        </label>

                        <input
                            id="file-upload"
                            type="file"
                            accept="audio/*,video/*"
                            style={{ display: "none" }}
                            onChange={async (event) => {

                                const file = event.target.files[0]

                                if (!file) {
                                    return
                                }

                                // let the same file be picked again later
                                event.target.value = ""

                                setStatus("loading...")

                                try {
                                    // play it from this computer when the browser can decode it
                                    const local = await loadLocally(file)

                                    if (local) {
                                        onTrackLoaded(local, "file")
                                        setStatus("loaded ♡")
                                        return
                                    }

                                    // otherwise the server converts it, within cloud run's size limit
                                    if (file.size > SERVER_UPLOAD_MB * 1024 * 1024) {
                                        setStatus(`this format needs to be under ${SERVER_UPLOAD_MB}MB ♡`)
                                        return
                                    }

                                    setStatus("uploading...")

                                    const formData = new FormData()

                                    formData.append(
                                        "file",
                                        file
                                    )

                                    const data = await apiFetch("/upload", {
                                        method: "POST",
                                        body: formData,
                                    })

                                    onTrackLoaded(data, "file")

                                    setStatus("uploaded ♡")
                                } catch (error) {
                                    setStatus(error.message)
                                }
                            }}
                        />

                        <label
                            htmlFor="folder-upload"
                            className="upload-button folder-button"
                            onClick={() => Tone.start()}
                        >
                            ♫      OPEN MUSIC FOLDER      ♫
                        </label>

                        <input
                            id="folder-upload"
                            type="file"
                            // lets the picker choose a whole folder; files stay on this computer
                            webkitdirectory=""
                            style={{ display: "none" }}
                            onChange={(event) => {
                                const tracks = tracksFromFolder(event.target.files)

                                event.target.value = ""

                                if (tracks.length === 0) {
                                    setStatus("no songs in that folder ♡")
                                    return
                                }

                                onFolderLoaded(tracks)
                                setStatus(`${tracks.length} song${tracks.length === 1 ? "" : "s"} loaded ♡`)
                            }}
                        />

                        <p className="upload-note">
                            audio & video supported
                        </p>

                    </div>

                </div>

            </div>

        </section>
    )
}

export default SourcePanel