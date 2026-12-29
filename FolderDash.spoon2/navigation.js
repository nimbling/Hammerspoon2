"use strict";
const C=require("./core.js");

module.exports=function createNavigation(hs,runtime,report,options={},getUI=()=>null) {
    const helperPath=__dirname+"/native/FolderDashDrag";
    const enabled=options.nativeDrop!==false && typeof hs.task.create==="function" && hs.fs.exists(helperPath);
    const startup=0.035,dwell=0.001,restoreDelay=1/60;
    let task=null,ready=false,stopped=false,buffer="",current=null,sequence=0;
    let last=null,helperError=null;
    function send(value) {if(task && task.isRunning)task.sendInput(JSON.stringify(value)+"\n");}
    function later(s,delay,fn) {
        const timer=runtime.after(delay,()=>{if(current===s)fn();});s.timers.push(timer);return timer;
    }
    function front(s) {return (hs.application.frontmost()||{}).pid===s.pid;}
    function dialog(s) {
        if(!front(s))return null;
        const role=C.attr(s.dialog,"AXRole");
        return ["AXWindow","AXSheet"].includes(role) ? s.dialog : null;
    }
    function mouse(s,type,point) {
        const event=hs.eventtap.makeMouseEvent(hs.eventtap.eventTypes[type],point.x,point.y,0);
        if(!event)throw new Error("Cannot create native drag input");
        if(type==="leftMouseDragged")s.ownMoves.push({x:point.x,y:point.y});
        event.flags=[];event.post();
    }
    function restore(s) {
        if(s.motionTap){runtime.removeTap(s.motionTap);s.motionTap=null;}
        if(s.saved && s.down && !s.restored) {
            hs.mouse.setAbsolutePosition(s.saved.x,s.saved.y);
            s.restored=true;
            if(last && last.id===s.id)last.pointerReturnMs=Date.now()-s.startedAt;
        }
    }
    function clear(s,cancelDrag=false) {
        for(const timer of s.timers)runtime.cancel(timer);s.timers=[];
        if(cancelDrag && s.began && !s.ended) {
            // Escape cancels the native drag before button release, so an app switch
            // cannot turn a folder-navigation attempt into a drop in another app.
            hs.eventtap.keyStroke([],"escape",null);
        }
        if(s.down && !s.up) {mouse(s,"leftMouseUp",s.target || s.saved);s.up=true;}
        restore(s);
        if(s.releaseHold){s.releaseHold();s.releaseHold=null;}
        send({action:"discard"});
    }
    function finish(s,ok,reason) {
        if(current!==s)return;
        clear(s,!ok);current=null;
        last.success=ok;last.phase=reason;
        if(ok && s.completed)s.completed(s.path);
    }
    function fail(s,reason) {
        if(current!==s)return;
        finish(s,false,reason);
        report(new Error("Native folder drop failed: "+reason+". Click the folder again to retry."));
    }
    function confirm(s) {
        if(current!==s || !s.ended || !s.restored)return;
        if(!dialog(s)){finish(s,false,"focus or dialog changed");return;}
        if(!s.operation){fail(s,"native drop rejected");return;}
        const path=C.dialogPath(s.dialog);
        const normalize=value=>value && (value.replace(/\/+$/,"") || "/");
        // Native acceptance is authoritative where AppKit exposes no AX path.
        // When it exposes one, wait for the actual target before recording success.
        if(!path || normalize(path)===normalize(s.path))finish(s,true,"completed");
        else later(s,0.02,()=>confirm(s));
    }
    function startInput(s) {
        if(!dialog(s)){last.frontAtCancel=(hs.application.frontmost()||{}).pid;finish(s,false,"focus or dialog changed");return;}
        if(hs.eventtap.checkMouseButtons().left){fail(s,"mouse pressed while preparing native drag");return;}
        s.startedAt=Date.now();s.down=true;hs.mouse.setAbsolutePosition(s.saved.x,s.saved.y);mouse(s,"leftMouseDown",s.saved);
        last.phase="starting native drag";
        function startDrag() {
            if(!dialog(s)){finish(s,false,"focus or dialog changed");return;}
            if(!s.sourceDown){later(s,0.004,startDrag);return;}
            mouse(s,"leftMouseDragged",{x:s.saved.x+(s.target.x>=s.saved.x ? 8 : -8),y:s.saved.y});
        }
        later(s,startup/2,startDrag);
        function drop() {
            if(!dialog(s)){finish(s,false,"focus or dialog changed");return;}
            // Never race ahead of the source's actual NSDraggingSession callback.
            if(!s.began){later(s,0.004,drop);return;}
            last.phase="dropping folder";
            mouse(s,"leftMouseDragged",s.target);
            later(s,dwell,()=>{
                if(!dialog(s)){finish(s,false,"focus or dialog changed");return;}
                mouse(s,"leftMouseUp",s.target);s.up=true;
                later(s,restoreDelay,()=>{restore(s);confirm(s);});
            });
        }
        later(s,startup,drop);
        later(s,1.2,()=>fail(s,s.began ? "native drop was not confirmed" : "native drag did not start"));
    }
    function place(s) {
        if(!dialog(s)){finish(s,false,"focus or dialog changed");return;}
        const types=hs.eventtap.eventTypes;
        // Preparation stays asynchronous and motion is unrestricted until here.
        // During the short pointer round trip, consume physical movement while
        // letting our two registered drag moves pass through unchanged.
        s.motionTap=runtime.tap([types.mouseMoved,types.leftMouseDragged],event=>{
            if(current!==s || !s.motionTap)return hs.eventtap.emit;
            if(event.code===types.leftMouseDragged) {
                const point=event.location;
                const index=s.ownMoves.findIndex(p=>Math.abs(p.x-point.x)<1 && Math.abs(p.y-point.y)<1);
                if(index>=0){s.ownMoves.splice(index,1);s.pin={...point};return hs.eventtap.emit;}
            }
            if(s.pin)hs.mouse.setAbsolutePosition(s.pin.x,s.pin.y);
            last.suppressedMotionEvents=(last.suppressedMotionEvents || 0)+1;
            return hs.eventtap.consume;
        },false);
        s.saved=hs.mouse.absolutePosition();s.pin={...s.saved};last.source={...s.saved};
        last.phase="placing native source";
        send({action:"place",id:s.id,x:s.saved.x,y:s.saved.y});
        later(s,0.25,()=>{if(s.motionTap)fail(s,"native pointer handoff timed out");});
    }
    function prepare(s) {
        if(!front(s)){finish(s,false,"focus changed");return;}
        if(hs.eventtap.checkMouseButtons().left) {
            if(++s.releaseChecks>250){finish(s,false,"mouse was not released");return;}
            later(s,0.008,()=>prepare(s));return;
        }
        s.dialog=C.findDialog(hs.application.fromPID(s.pid));
        const frame=C.frame(s.dialog);
        if(!frame){finish(s,false,"file dialog not found");return;}
        s.saved=hs.mouse.absolutePosition();
        // Keep clear of the sidebar and the Open/Save/Cancel controls.
        s.target={x:frame.x+frame.w*0.6,y:frame.y+frame.h*0.5};
        last.phase="preparing native drag";last.source={...s.saved};last.target={...s.target};
        send({action:"prepare",id:s.id,path:s.path,x:s.saved.x,y:s.saved.y});
        later(s,0.5,()=>{if(!s.down && !s.checkingAccess)fail(s,"native source did not prepare");});
    }
    function accessReady(s) {
        s.checkingAccess=false;
        const app=hs.application.fromPID(s.pid);
        if(!app){finish(s,false,"application closed during folder access");return;}
        let tries=0;
        function resume() {
            if(!front(s)) {
                if(++tries>=35){finish(s,false,"application did not reactivate after folder access");return;}
                later(s,0.02,resume);return;
            }
            // A macOS consent sheet may have hidden/rebuilt FolderDash's UI.
            const ui=getUI();
            if(ui && ui.holdXRay && !ui.status().xrayHeld) {
                if(s.releaseHold)s.releaseHold();
                s.releaseHold=ui.holdXRay();
            }
            place(s);
        }
        if(!front(s))app.activate(false);
        resume();
    }
    function onMessage(message) {
        if(stopped)return;
        if(message.event==="helper-ready"){ready=true;helperError=null;return;}
        const s=current;
        if(!s || message.id!==s.id)return;
        if(last.events.length<32)last.events.push({event:message.event,ms:s.startedAt ? Date.now()-s.startedAt : null,operation:message.operation,window:message.window,hitWindow:message.hitWindow,hitChecks:message.hitChecks});
        if(message.event==="checking-access") {
            s.checkingAccess=true;last.phase="checking folder access";
            later(s,120,()=>{if(s.checkingAccess)fail(s,"folder access request was not completed");});
        }
        else if(message.event==="prepared" && !s.motionTap)accessReady(s);
        else if(message.event==="placed" && !s.down)startInput(s);
        else if(message.event==="source-down")s.sourceDown=true;
        else if(message.event==="began")s.began=true;
        else if(message.event==="ended") {
            s.ended=true;s.operation=message.operation;
            confirm(s);
        } else if(message.event==="error")fail(s,message.message || "native helper error");
    }
    if(enabled) {
        try {
            task=hs.task.create(helperPath,[],()=>{
                ready=false;helperError="native helper exited";
                if(current)fail(current,helperError);
            },null,(stream,data)=>{
                if(stream!=="stdout" || !data)return;
                buffer+=data;
                if(buffer.length>65536){buffer="";return;}
                let newline;
                while((newline=buffer.indexOf("\n"))>=0) {
                    const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);
                    try {onMessage(JSON.parse(line));} catch(error) {
                        helperError=String(error);
                        if(current)fail(current,"native helper response failed");
                    }
                }
            });
            task.start();
        } catch(error) {helperError=String(error);task=null;}
    }
    return {
        navigate(pid,path,completed) {
            if(stopped || current)return false;
            if(!ready || !task || !task.isRunning) {
                last={pid,path,route:"native",phase:"native helper unavailable",success:false};
                const reason=!enabled ? (options.nativeDrop===false ? "nativeDrop is disabled in config" : "helper not found at "+helperPath)
                    : !task || !task.isRunning ? "helper failed to launch"+(helperError ? " ("+helperError+")" : "")+". Check it is executable: chmod +x \""+helperPath+"\""
                    : "helper is running but never reported ready";
                report(new Error("Native folder navigation unavailable: "+reason));
                return false;
            }
            if(typeof path!=="string" || !path || /[\r\n]/.test(path))return false;
            const expanded=path.replace(/^~(?=\/)/,hs.fs.homeDirectory());
            if(!expanded.startsWith("/"))return false;
            const app=hs.application.fromPID(pid);
            if(!app)return false;
            const s={id:++sequence,pid,path:expanded,completed,timers:[],ownMoves:[],releaseChecks:0,restored:false};
            // Acquired synchronously so the X-Ray click never hides its overlay.
            const ui=getUI();s.releaseHold=ui && ui.holdXRay ? ui.holdXRay() : null;
            current=s;last={id:s.id,pid,path:expanded,route:"native",phase:"activating",success:null,events:[]};
            let attempts=0;
            function waitForFront() {
                if(front(s)){prepare(s);return;}
                if(++attempts<35)later(s,0.02,waitForFront);
                else finish(s,false,"application did not activate");
            }
            if(!front(s))app.activate(false);
            waitForFront();return true;
        },
        isNavigating:()=>!!current,
        isPointerBusy:()=>!!(current && current.motionTap),
        status() {
            return {navigating:!!current,lastNavigation:last,
                nativeDrop:{enabled,ready,nativeOnly:true,asyncPreparation:true,sourceReadiness:"hit-test",folderAccessCheck:true,helperError,lastAttempt:last,startupMs:startup*1000,dwellMs:dwell*1000}};
        },
        stop() {
            stopped=true;
            if(current){clear(current,true);current=null;}
            ready=false;
            if(task){task.terminate();task=null;}
        },
    };
};
