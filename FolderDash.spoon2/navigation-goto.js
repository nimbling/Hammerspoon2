"use strict";
const {attr,children,walk} = require("./core.js");

module.exports = function createNavigation(hs, runtime, report) {
    let current = null, lastNavigation = null;
    function navigate(pid,path,completed) {
        if (current) return false;
        if(typeof path!=="string" || !path || /[\r\n]/.test(path)) return false;
        const expanded = path.replace(/^~(?=\/)/,hs.fs.homeDirectory());
        if(!hs.fs.isDirectory(expanded)) {report(new Error("Folder not found: " + path));return false;}
        const app=hs.application.fromPID(pid);
        if(!app)return false;
        const session={app,pid,offs:[],timers:[],done:false,clipboard:null};
        lastNavigation={pid,path,phase:"activating",success:null};
        current=session;
        const later=(delay,fn)=>{const t=runtime.after(delay,()=>{if(current===session)fn();});session.timers.push(t);};
        function isFront(){return (hs.application.frontmost()||{}).pid===pid;}
        function restoreClipboard() {
            const saved=session.clipboard;
            if(!saved)return;
            // Do not overwrite a new user copy while a paste is completing.
            if(hs.pasteboard.changeCount===saved.count) {
                if(saved.text!==null) hs.pasteboard.writeString(saved.text);
                else if(saved.image) hs.pasteboard.writeImage(saved.image);
                else hs.pasteboard.clear();
            }
            session.clipboard=null;
        }
        function finish(ok,reason) {
            if(current!==session)return;
            for(const off of session.offs)off();
            for(const timer of session.timers)runtime.cancel(timer);
            restoreClipboard();
            lastNavigation.success=ok;
            lastNavigation.phase=reason || (ok ? "completed" : lastNavigation.phase);
            current=null;
            if(ok && completed)completed(path);
        }
        session.cancel=()=>finish(false);
        function fieldIn(sheet) {
            return walk(sheet,el=>attr(el,"AXIdentifier")==="PathTextField",4) ||
                walk(sheet,el=>attr(el,"AXRole")==="AXTextField" && attr(el,"AXSubrole")!=="AXSearchField",3);
        }
        function goToSheet() {
            // Never mistake the existing Open/Save sheet (or its filename) for Go To Folder.
            return walk(app.axElement(),el => attr(el,"AXIdentifier")==="GoToWindow" ||
                (["AXSheet","AXWindow"].includes(attr(el,"AXRole")) &&
                !!walk(el,n=>attr(n,"AXIdentifier")==="PathTextField",3)),4);
        }
        function commit(sheet) {
            if(session.done || !isFront())return false;
            const field=fieldIn(sheet);
            if(!field)return false;
            session.done=true;
            lastNavigation.phase="filling Go To Folder";
            try {
                field.setAttributeValue("AXValue",expanded);
                if(attr(field,"AXValue")!==expanded)throw new Error("AX value was not accepted");
                field.setAttributeValue("AXFocused",true);
                if(!isFront()){finish(false);return true;}
                hs.eventtap.keyStroke([],"return",null);
                later(0.08,()=>finish(true));
            } catch (_) {
                try {
                    field.setAttributeValue("AXFocused",true);
                    const text=hs.pasteboard.readString();
                    const image=text===null ? hs.pasteboard.readImage() : null;
                    if(!hs.pasteboard.writeString(expanded))throw new Error("Cannot paste folder path");
                    session.clipboard={text,image,count:hs.pasteboard.changeCount};
                    if(!isFront()){finish(false);return true;}
                    hs.eventtap.keyStroke(["cmd"],"a",null);
                    hs.eventtap.keyStroke(["cmd"],"v",null);
                    later(0.05,()=>{
                        if(!isFront()){finish(false);return;}
                        hs.eventtap.keyStroke([],"return",null);
                        later(0.1,()=>finish(true));
                    });
                } catch(error) {report(error);finish(false);}
            }
            return true;
        }
        let attempts=0;
        function scan() {
            if(session.done)return;
            if(!isFront()){finish(false,"focus changed");return;}
            const sheet=goToSheet();
            if(sheet && commit(sheet))return;
            if(++attempts<25)later(0.02,scan);
            else finish(false,"Go To Folder field not found");
        }
        function sendGoTo() {
            lastNavigation.phase="waiting for Go To Folder";
            const axApp=app.axElement();
            const onCreated=()=>{later(0,scan);};
            session.offs.push(runtime.watch(axApp,"AXWindowCreated",onCreated));
            for(const win of children(axApp))session.offs.push(runtime.watch(win,"AXSheetCreated",onCreated));
            // Native file panels may live in an AppKit helper process. System events
            // route through the focused panel; posting to the owning app's PID does not.
            hs.eventtap.keyStroke(["cmd","shift"],"g",null);
            later(0.02,scan);
        }
        let activationTries=0;
        function waitForFront() {
            if(isFront()){sendGoTo();return;}
            if(++activationTries<35)later(0.02,waitForFront);
            else finish(false,"application did not activate");
        }
        app.activate(false);
        waitForFront();
        return true;
    }
    return {navigate,isNavigating:()=>!!current,status:()=>({navigating:!!current,lastNavigation}),stop(){if(current)current.cancel();}};
};
