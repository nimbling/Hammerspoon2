"use strict";
// Who is logged in, for the top of the menu: photo, name, plan and storage.
const dropbox = require("./dropbox.js");
const SIZE = 36; // points; the canvas draws at the screen's resolution

const sizeText = (bytes) => {
    for (const [unit, size] of [["TB", 1024 ** 4], ["GB", 1024 ** 3], ["MB", 1024 ** 2]])
        if (bytes >= size) return `${(bytes / size).toFixed(1)} ${unit}`;
    return `${Math.round(bytes / 1024)} KB`;
};

// A round photo, or initials for people without one
async function portrait(account) {
    let photo = null;
    if (account.profile_photo_url) photo = await HSImage.fromURL(account.profile_photo_url).catch(() => null);
    const frame = { x: 0, y: 0, w: SIZE, h: SIZE };
    const canvas = hs.canvas.create(frame);
    try {
        if (photo) canvas.appendElements([{ type: "oval", action: "clip", frame }, { type: "image", image: photo, imageScaling: "scaleProportionally", frame }]);
        else {
            const initials = account.name.abbreviated_name || account.name.display_name.slice(0, 1);
            canvas.appendElements([{ type: "oval", action: "fill", fillColor: "#0061FE", frame },
                { type: "text", text: initials, textSize: 15, textWeight: "semibold", textColor: "#FFFFFF", textAlignment: "center", frame: { x: 0, y: 9, w: SIZE, h: 20 } }]);
        }
        return canvas.imageFromCanvas();
    }
    finally { canvas.destroy(); }
}

async function storage() {
    const { used, allocation } = await dropbox.call("users/get_space_usage");
    const total = allocation.allocated;
    return total ? `${(used / total * 100).toFixed(1)}% of ${sizeText(total)} used` : `${sizeText(used)} used`;
}

const plan = (account) => { const t = account.account_type[".tag"]; return "Dropbox " + t[0].toUpperCase() + t.slice(1); };

module.exports = { portrait, storage, plan };
