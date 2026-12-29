"use strict";
const C=require("./core.js");

module.exports=function createWatcher(hs,runtime,storage,ui,navigation,report) {
    let current=null,frontPID=null,appOffs=[],dialogOffs=[],pollTimer=null,epoch=0;
    let stopped=false,scanGeneration=0;
    const pendingScans=new Set();
    function clearDialog() {
        epoch++;
        runtime.cancel(pollTimer);pollTimer=null;
        for(const off of dialogOffs)off();dialogOffs=[];
        current=null;ui.destroy();
    }
    function closeDialog() {
        const previous=current;
        clearDialog();
        if(previous && previous.lastPath)storage.addRecent(previous.lastPath);
    }
    function frontMatches(pid) {return (hs.application.frontmost()||{}).pid===pid;}
    function updatePath() {
        if(!current || navigation.isPointerBusy && navigation.isPointerBusy())return;
        const path=C.dialogPath(current.dialog);
        if(path)current.lastPath=path;
        ui.reposition();
    }
    function watchOpenDialog(session) {
        const localEpoch=epoch;
        for(const name of ["AXMoved","AXResized","AXWindowMoved","AXWindowResized","AXValueChanged"]) {
            dialogOffs.push(runtime.watch(session.dialog,name,updatePath));
            const parent=C.attr(session.dialog,"AXParent");
            if(parent && C.attr(parent,"AXRole")==="AXWindow")dialogOffs.push(runtime.watch(parent,name,updatePath));
        }
        dialogOffs.push(runtime.watch(session.dialog,"AXUIElementDestroyed",()=>{
            if(current===session)runtime.after(0,()=>{if(current===session && !navigation.isNavigating())checkCurrent();});
        }));
        let failures=0;
        function checkCurrent() {
            if(stopped || epoch!==localEpoch || current!==session)return;
            if(navigation.isPointerBusy && navigation.isPointerBusy()){pollTimer=runtime.after(0.2,checkCurrent);return;}
            const app=hs.application.fromPID(session.pid);
            if(!app || !app.isRunning){closeDialog();return;}
            try {
                const dialog=C.findDialog(app);
                if(!dialog) {
                    if(navigation.isNavigating()) {pollTimer=runtime.after(0.2,checkCurrent);return;}
                    closeDialog();return;
                }
                failures=0;session.dialog=dialog;
                updatePath();
            } catch(error) {
                if(++failures>=5){closeDialog();return;}
            }
            pollTimer=runtime.after(0.2,checkCurrent);
        }
        pollTimer=runtime.after(0.2,checkCurrent);
    }
    function scan(app) {
        if(stopped || !app || !frontMatches(app.pid) || app.kind!=="standard" || storage.isAppExcluded(app.name))return;
        if(current && current.pid===app.pid)return;
        const dialog=C.findDialog(app);
        if(!dialog)return;
        // Switching apps suspends the previous dialog; it has not been closed.
        clearDialog();
        current={pid:app.pid,dialog,lastPath:C.dialogPath(dialog)};
        ui.attach(current);
        watchOpenDialog(current);
    }
    function scanSoon(pid) {
        for(const timer of pendingScans)runtime.cancel(timer);pendingScans.clear();
        const generation=++scanGeneration;
        // Bounded retries catch delayed Chromium Save panels without perpetual polling.
        for(const delay of [0.04,0.15,0.3,0.5,1,2,3,4,5,6]) {
            let timer;
            timer=runtime.after(delay,()=>{
                pendingScans.delete(timer);
                if(stopped || scanGeneration!==generation || !frontMatches(pid) || current && current.pid===pid)return;
                scan(hs.application.fromPID(pid));
            });
            pendingScans.add(timer);
        }
    }
    function watchApp(app) {
        if(!app || app.kind!=="standard" || app.pid===frontPID)return;
        for(const off of appOffs)off();appOffs=[];frontPID=app.pid;
        if(storage.isAppExcluded(app.name))return;
        const axApp=app.axElement();
        const onCreated=()=>{
            if(frontMatches(app.pid)){runtime.after(0,()=>scan(hs.application.fromPID(app.pid)));scanSoon(app.pid);}
        };
        for(const name of ["AXWindowCreated","AXSheetCreated","AXFocusedWindowChanged"])appOffs.push(runtime.watch(axApp,name,onCreated));
        for(const win of C.children(axApp))appOffs.push(runtime.watch(win,"AXSheetCreated",onCreated));
    }
    function activated(app) {
        if(stopped)return;
        // Always reconcile from the actual frontmost app: activation event ordering varies.
        const front=app || hs.application.frontmost();
        if(!front)return;
        if(current && front.pid===current.pid && !storage.isAppExcluded(front.name))ui.show();
        else ui.hide();
        watchApp(front);scan(front);scanSoon(front.pid);
        runtime.after(0.02,()=>{
            const actual=hs.application.frontmost();
            if(!actual)return;
            if(current && current.pid===actual.pid && !storage.isAppExcluded(actual.name))ui.show();
            else ui.hide();
            watchApp(actual);scan(actual);
        });
    }
    function deactivated(app) {
        if(current && app && app.pid===current.pid && !frontMatches(current.pid))ui.hide();
    }
    function terminated(app) {
        if(current && app && current.pid===app.pid)closeDialog();
        if(app && app.pid===frontPID){for(const off of appOffs)off();appOffs=[];frontPID=null;}
    }
    let keyTap=null;
    function stop() {
        if(stopped)return;
        stopped=true;
        for(const timer of pendingScans)runtime.cancel(timer);pendingScans.clear();
        clearDialog();for(const off of appOffs)off();appOffs=[];
        runtime.removeTap(keyTap);
        hs.application.off("didActivate",activated);
        hs.application.off("didDeactivate",deactivated);
        hs.application.off("didTerminate",terminated);
    }
    try {
    hs.application.on("didActivate",activated);
    hs.application.on("didDeactivate",deactivated);
    hs.application.on("didTerminate",terminated);
    keyTap=runtime.tap([hs.eventtap.eventTypes.keyDown],event=>{
        const flags=event.flags,map=hs.keycodes.map;
        if(flags.includes("cmd") && !flags.includes("alt") && !flags.includes("ctrl") &&
            [map.o,map.s].includes(event.keyCode)) {
            const front=hs.application.frontmost();
            if(front && !storage.isAppExcluded(front.name))runtime.after(0,()=>{watchApp(front);scanSoon(front.pid);});
        }
        return hs.eventtap.emit;
    },true);
    activated(hs.application.frontmost());
    } catch(error) {stop();throw error;}
    return {
        rescan:()=>{activated(hs.application.frontmost());},
        status:()=>({pid:current && current.pid,lastPath:current && current.lastPath,watchedAppPID:frontPID}),
        stop,
    };
};
