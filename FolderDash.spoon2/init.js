"use strict";
const {createRuntime}=require("./core.js");
const buildHelper=require("./build-helper.js");
const helper=__dirname+"/native/FolderDashDrag";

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
let wanted=false; // false once stopped, so a finished build or delayed start does nothing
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
    wanted=true;
    if(spoon.nativeDrop && !hs.fs.exists(helper)) {
        showAlert("FolderDash: building its helper, one time only…",4);
        buildHelper(helper+".swift",helper).then(()=>{if(wanted)start();},report);
        return false;
    }
    // Read settings here, so changes made after loading the Spoon are respected.
    options={...files,panelSide:spoon.panelSide,maxRecents:spoon.maxRecents,nativeDrop:spoon.nativeDrop,alert:showAlert};
    if(!hs.permissions.checkAccessibility()){report(new Error("Accessibility permission required"));return false;}
    try {
        if(!hs.fs.exists(data))hs.fs.mkdir(data);
        // The panel opens these in a text editor, so they have to exist.
        for(const [file,header] of [[files.favoritesFile,"# FolderDash favorites, one folder per line"],
            [files.recentsFile,"# FolderDash recents"],
            [files.excludedAppsFile,"# FolderDash excluded apps, one name per line. * matches anything, as in: Adobe *"]])
            if(!hs.fs.exists(file))hs.fs.write(file,header+"\n",false);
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
    wanted=false;
    // Runtime first prevents pending callbacks from rebuilding resources during teardown.
    if(runtime)runtime.stop();
    if(watcher)watcher.stop();
    if(navigation)navigation.stop();
    if(ui)ui.destroy();
    watcher=navigation=ui=runtime=null;running=false;
}
const spoon=module.exports={
    // Settings; change them with the `config` option of hs.spoons.use().
    panelSide:"right",   // "left" or "right" of the dialog
    maxRecents:20,
    nativeDrop:true,     // use the bundled drag helper
    alerts:null,         // optional {show(message,seconds)}; defaults to hs.ui.alert

    // Starts by itself, but only after hs.spoons.use() has applied its `config`.
    init(){wanted=true;hs.timer.doAfter(0,()=>{if(wanted)start();});},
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
