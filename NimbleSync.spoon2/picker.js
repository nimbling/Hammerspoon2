"use strict";
// The window for picking folders. The page is picker.html
const windows = require("./windows.js");
module.exports = {
    openPicker: (answer) => windows.openWindow("folders", { file: "picker.html", resize: true, done: ["apply"], answer }),
    closePicker: () => windows.close("folders"),
    pickerWeb: () => windows.web("folders"),
};
