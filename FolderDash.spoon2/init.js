"use strict";
const {createRuntime}=require("./core.js");

// Outside the Spoon: Spoonfeeder reloads Hammerspoon when anything inside a .spoon2 folder changes.
const data=hs.appinfo.configDir+"/folderdash";
const files={
    favoritesFile:data+"/favorites.txt",
    recentsFile:data+"/recents.txt",
    excludedAppsFile:data+"/excluded_apps.txt",
    // Not .js, because a .js write in the config folder triggers an auto-reload.
    colorsFile:data+"/colors.txt",
};
let options=null;
let runtime=null,storage=null,navigation=null,ui=null,watcher=null,running=false,lastError=null;
function showAlert(message,duration=3) {
    if(spoon.alerts)spoon.alerts.show(message,duration);
    else hs.ui.alert(message).duration(duration).show();
}
function report(error) {
    lastError=error && error.message || String(error);
    console.error("FolderDash: "+lastError);showAlert("FolderDash: "+lastError);
}
function start() {
    if(running)return true;
    // Read settings here, so changes made after loading the Spoon are respected.
    options={...files,panelSide:spoon.panelSide,maxRecents:spoon.maxRecents,nativeDrop:spoon.nativeDrop,alert:showAlert};
    if(!hs.permissions.checkAccessibility()){report(new Error("Accessibility permission required"));return false;}
    try {
        if(!hs.fs.exists(data))hs.fs.mkdir(data);
        runtime=createRuntime(hs,report);
        storage=require("./storage.js")(hs,options,report);
        navigation=require("./navigation.js")(hs,runtime,report,options,()=>ui);
        ui=require("./ui.js")(hs,runtime,storage,navigation.navigate,options,report);
        watcher=require("./watcher.js")(hs,runtime,storage,ui,navigation,report);
        running=true;lastError=null;
        return true;
    } catch(error) {stop();report(error);return false;}
}
function stop() {
    // Runtime first prevents pending callbacks from rebuilding resources during teardown.
    if(runtime)runtime.stop();
    if(watcher)watcher.stop();
    if(navigation)navigation.stop();
    if(ui)ui.destroy();
    watcher=navigation=ui=runtime=null;running=false;
}
const spoon=module.exports={
    // Settings; edit here, because init() starts the Spoon as soon as it is loaded.
    panelSide:"right",   // "left" or "right" of the dialog
    maxRecents:20,
    nativeDrop:true,     // use the bundled drag helper
    alerts:null,         // optional {show(message,seconds)}; defaults to hs.ui.alert

    init(){start();},    // Spoonfeeder only loads Spoons, so start here
    start,stop,
    restart(){stop();return start();},
    rescan(){if(watcher)watcher.rescan();},
    navigate(pid,path){return navigation ? navigation.navigate(pid,path,chosen=>storage.addRecent(chosen)) : false;},
    showFavorites(){if(ui)ui.showPopover("favorites");},
    showRecents(){if(ui)ui.showPopover("recents");},
    status(){return {running,lastError,...(watcher ? watcher.status() : {}),...(ui ? ui.status() : {}),
        ...(navigation ? navigation.status() : {}),
        resources:runtime ? runtime.status() : {timers:0,taps:0,axListeners:0},
        ...files};},
};
