"use strict";
const C = require("./core.js");
const createPicker = require("./picker.js");
const PANEL_W=64, ICON=44, ROW=44, POP_W=280, MAX_ROWS=8, PAD=8;
const BAR_COLOR="#1C1C1E", BAR_ALPHA="F7", XRAY_COLOR="#00C8D4", ICON_COLOR="#D9D9D9";
function rectangle(id,x,y,w,h,color,radius=0,tracking=false) {
    return {id,type:"rectangle",action:"fill",fillColor:color,frame:{x,y,w,h},
        roundedRectRadii:{xRadius:radius,yRadius:radius},trackMouseDown:tracking,trackMouseUp:tracking,trackMouseEnterExit:tracking};
}
function text(id,value,x,y,w,h,size=13,color="#FFFFFF",alignment="left") {
    return {id,type:"text",text:value,textSize:size,textColor:color,textAlignment:alignment,frame:{x,y,w,h}};
}
module.exports = function createUI(hs,runtime,storage,navigate,options,report) {
    let panel=null,pop=null,overlay=null,preview=null,tip=null;
    let clickTap=null,shieldTap=null,moveTap=null,moveTimer=null,pendingPress=null;
    let current=null,shown=false,hovered=null;
    const xrayHolds=new Set();
    let overlayHideCount=0,lastOverlayHideReason=null;
    let entries=[],offset=0,source=null;
    const panelLevel=hs.canvas.windowLevels.modalPanel+1;
    const side=options.panelSide;
    let barColor=storage.loadColor("bar") || BAR_COLOR;
    let xrayColor=storage.loadColor("xray") || XRAY_COLOR;
    const picker=createPicker(hs,runtime,{level:panelLevel+2,
        targets:[
            {label:"Bar",defaultColor:BAR_COLOR,get:()=>barColor,
                onChange(color) {barColor=color;if(panel)panel.native.setElementAttribute(0,"fillColor",color+BAR_ALPHA);},
                onCommit:color=>storage.saveColor("bar",color)},
            {label:"X-Ray",defaultColor:XRAY_COLOR,get:()=>xrayColor,
                onChange(color) {xrayColor=color;if(preview)drawXRay(preview,"X-Ray");},
                onCommit:color=>storage.saveColor("xray",color)},
        ],
        link:{label:"Excluded Apps",onClick:()=>runOpen(storage.excludedAppsFile)},
        onTarget(index) {
            if(preview){preview.destroy();preview=null;}
            const win=index===1 && finderWindows()[0];
            if(!win)return;
            // Below the picker, unlike the real overlay, and never in the way of clicks.
            const f=win.frame;
            preview=C.createCanvas(hs,{x:f.x,y:f.y,w:f.w,h:f.h},panelLevel-1);
            preview.native.ignoreMouseEvents(true);
            drawXRay(preview,"X-Ray");preview.show();
        },
    });
    function runOpen(path) {hs.task.runAsync("/usr/bin/open",[path]).catch(report);}
    function clearTip() {if(tip){tip.destroy();tip=null;}}
    function tipFor(label,iconY) {
        clearTip();if(!panel)return;
        const f=panel.rect,w=label.length*7+24,h=30;
        const r={x:side==="left" ? f.x-w-8 : f.x+f.w+8,y:f.y+iconY+7,w,h};
        tip=C.createCanvas(hs,r,panelLevel+3);
        tip.native.ignoreMouseEvents(true);
        tip.native.appendElements([rectangle("bg",0,0,w,h,"#2C2C2E",6),text("tip",label,12,7,w-24,18)]);
        tip.show();
    }
    // Bottom of the bar, but never on top of the clock in a very short dialog.
    function gearY(h) {return Math.max(118,h-ICON-10);}
    function iconRects() {
        if(!panel)return [];
        return [10,64,gearY(panel.rect.h)].map(y=>({x:panel.rect.x+10,y:panel.rect.y+y,w:ICON,h:ICON}));
    }
    function selectXRay(path,pid) {
        navigate(pid,path,chosen=>storage.addRecent(chosen));
        if(!xrayHolds.size)hideOverlay("navigation without hold");
    }
    function popClick(id) {
        if(!pop || typeof id!=="string")return;
        if(id==="arrowUp" && offset>0){offset--;drawRows();}
        else if(id==="arrowDown" && offset+MAX_ROWS<entries.length){offset++;drawRows();}
        else if(/^row_\d+$/.test(id)) {
            const path=entries[offset+Number(id.slice(4))],pid=current.pid,kind=source;
            dismiss();
            if(path)navigate(pid,path,kind==="favorites" ? chosen=>storage.addRecent(chosen) : null);
        }
    }
    function startClickTap() {
        if(clickTap)return;
        const types=hs.eventtap.eventTypes;
        clickTap=runtime.tap([types.leftMouseDown,types.leftMouseUp],event=>{
            if(event.code===types.leftMouseUp) {
                if(!pendingPress)return hs.eventtap.emit;
                const press=pendingPress;pendingPress=null;
                runtime.after(0,()=>{
                    if(!shown || !current || press.pid!==current.pid || !C.inside(event.location,press.frame))return;
                    if(press.kind==="xray")selectXRay(press.path,press.pid);
                    else if(press.kind==="row" && pop===press.pop)popClick(press.id);
                    else if(press.kind==="icon")iconClick(press.index);
                });
                return hs.eventtap.consume;
            }
            if(!shown || !panel || xrayHolds.size)return hs.eventtap.emit;
            const index=iconRects().findIndex(r=>C.inside(event.location,r));
            if(index>=0) {
                const frame=iconRects()[index];
                if(index<2 && event.flags.includes("alt")) {
                    pendingPress={kind:"swallow",pid:current.pid,frame};
                    runtime.after(0,()=>{dismiss();runOpen(index===0 ? storage.favoritesFile : storage.recentsFile);});
                } else pendingPress={kind:"icon",pid:current.pid,frame,index};
                return hs.eventtap.consume;
            }
            if(pop && C.inside(event.location,pop.rect)) {
                const pos={x:event.location.x-pop.rect.x,y:event.location.y-pop.rect.y};
                const hit=pop.native.canvasElements().find(el=>/^(row_\d+|arrowUp|arrowDown)$/.test(el.id) && C.inside(pos,el.frame));
                pendingPress={kind:"row",pid:current.pid,frame:{...pop.rect},pop,id:hit && hit.id};
                return hs.eventtap.consume;
            }
            if(!pop && !picker.isOpen() && hovered && C.inside(event.location,hovered.frame) &&
                !C.inside(event.location,C.frame(current.dialog)) && !C.inside(event.location,panel.rect)) {
                pendingPress={kind:"xray",pid:current.pid,path:hovered.path,frame:{...hovered.frame}};
                return hs.eventtap.consume;
            }
            return hs.eventtap.emit;
        },false);
    }
    function panelFrame(dialog) {
        return {x:side==="left" ? dialog.x-PANEL_W : dialog.x+dialog.w,y:dialog.y,w:PANEL_W,h:dialog.h};
    }
    function buildPanel(dialogFrame) {
        if(panel)panel.destroy();
        const gy=gearY(dialogFrame.h);
        panel=C.createCanvas(hs,panelFrame(dialogFrame),panelLevel);
        panel.native.appendElements([
            rectangle("background",0,0,PANEL_W,dialogFrame.h,barColor+BAR_ALPHA,10),
            rectangle("heartHover",10,10,44,44,"#FFFFFF00",8,true),
            text("heart","♥",10,9,44,44,36,"#FF375F","center"),
            rectangle("clockHover",10,64,44,44,"#FFFFFF00",8,true),
            text("clock","◔",10,63,44,44,36,ICON_COLOR,"center"),
            rectangle("gearHover",10,gy,44,44,"#FFFFFF00",8,true),
            text("gear","⚙\uFE0E",10,gy-1,44,44,36,ICON_COLOR,"center"),
        ]);
        panel.native.mouseCallback((canvas,event,id)=>{
            const icon=["heartHover","clockHover","gearHover"].indexOf(id),index=icon*2+1;
            if(icon<0)return;
            if(event==="mouseEnter") {
                canvas.setElementAttribute(index,"fillColor","#FFFFFF14");
                tipFor(["Favorites, alt-click to edit.","History","Settings"][icon],iconRects()[icon].y-panel.rect.y);
            } else if(event==="mouseExit") {
                canvas.setElementAttribute(index,"fillColor","#FFFFFF00");clearTip();
            } else if(event==="mouseUp" && !hs.eventtap.currentModifiers().includes("alt")) {
                iconClick(icon);
            }
        });
        panel.show();
    }
    function iconClick(index) {
        clearTip();
        if(index===2)togglePicker();
        else showPopover(index===0 ? "favorites" : "recents");
    }
    function besidePanel(width,screen) {
        const f=panel.rect;
        let x=side==="left" ? f.x+f.w : f.x-width;
        if(x<screen.x)x=f.x+f.w;
        if(x+width>screen.x+screen.w)x=f.x-width;
        return Math.max(screen.x,Math.min(x,screen.x+screen.w-width));
    }
    function togglePicker() {
        const wasOpen=picker.isOpen();
        dismiss();if(wasOpen || !panel || !current)return;
        const f=panel.rect,screen=C.screenFor(hs,f).frame;
        const y=Math.max(screen.y,Math.min(f.y+f.h-picker.height,screen.y+screen.h-picker.height));
        picker.open({x:besidePanel(picker.width,screen),y},f);
        hideOverlay("color picker opened");
    }
    function dismiss() {
        picker.close();
        if(shieldTap){runtime.removeTap(shieldTap);shieldTap=null;}
        if(pop){pop.destroy();pop=null;}
        entries=[];offset=0;
    }
    function drawRows() {
        const paging=entries.length>MAX_ROWS,arrowH=paging ? 28 : 0;
        const rows=entries.slice(offset,offset+MAX_ROWS);
        const top=PAD+arrowH;
        const elements=[rectangle("bg",0,0,POP_W,pop.rect.h,"#2C2C2EF7",8)];
        if(paging) {
            elements.push(rectangle("arrowUp",0,PAD,POP_W,arrowH,"#FFFFFF00",0,true));
            elements.push(text("upLabel","▲",0,PAD,POP_W,arrowH,13,offset>0 ? "#FFFFFFB3" : "#FFFFFF44","center"));
        }
        rows.forEach((path,i)=>{
            const y=top+i*ROW,p=C.parts(path);
            elements.push(rectangle("row_"+i,0,y,POP_W,ROW,"#FFFFFF00",0,true));
            if(i>0)elements.push(rectangle("line_"+i,16,y,POP_W-32,0.5,"#3A3A3C80"));
            elements.push(text("leaf_"+i,p.leaf,16,y+6,POP_W-32,18));
            elements.push(text("path_"+i,p.secondary,16,y+24,POP_W-32,14,11,"#808080"));
        });
        if(paging) {
            const y=top+rows.length*ROW;
            elements.push(rectangle("arrowDown",0,y,POP_W,arrowH,"#FFFFFF00",0,true));
            elements.push(text("downLabel","▼",0,y,POP_W,arrowH,13,offset+MAX_ROWS<entries.length ? "#FFFFFFB3" : "#FFFFFF44","center"));
        }
        pop.native.replaceElements(elements);
    }
    function showPopover(kind) {
        dismiss();if(!panel || !current)return;
        source=kind;
        entries=kind==="favorites" ? storage.loadFavorites() : storage.loadRecents();
        if(!entries.length){options.alert(kind==="favorites" ? "No favorites yet." : "No recents yet.",2);return;}
        const f=panel.rect,screen=C.screenFor(hs,f).frame;
        const h=Math.min(entries.length,MAX_ROWS)*ROW+PAD*2+(entries.length>MAX_ROWS ? 56 : 0);
        const x=besidePanel(POP_W,screen);
        const y=Math.max(screen.y,Math.min(f.y+(f.h-h)/2,screen.y+screen.h-h));
        pop=C.createCanvas(hs,{x,y,w:POP_W,h},panelLevel+2);
        drawRows();
        pop.native.mouseCallback((canvas,event,id)=>{
            if(typeof id!=="string")return;
            if(event==="mouseEnter" || event==="mouseExit") {
                if(id.startsWith("row_")) {
                    const index=canvas.canvasElements().findIndex(el=>el.id===id);
                    if(index>=0)canvas.setElementAttribute(index,"fillColor",event==="mouseEnter" ? "#FFFFFF0F" : "#FFFFFF00");
                }
                return;
            }
            if(event!=="mouseDown")return;
            popClick(id);
        });
        pop.show();
        shieldTap=runtime.tap([hs.eventtap.eventTypes.leftMouseDown],event=>{
            if(pop && !C.inside(event.location,pop.rect))dismiss();
            return hs.eventtap.emit;
        },true);
        hideOverlay();
    }
    function hideOverlay(reason) {
        if(hovered){overlayHideCount++;lastOverlayHideReason=reason || "unspecified";}
        if(overlay)overlay.hide();hovered=null;
    }
    function finderWindows() {
        const finder=hs.application.matchingBundleID("com.apple.finder");
        if(!finder)return [];
        // Hit-testing takes the first frame under the pointer, so this must be frontmost-first.
        // finder.allWindows no longer promises any order (and also includes minimized, fullscreen and
        // other-Space windows); orderedWindows() is WindowServer stacking order for the visible Spaces.
        return hs.window.orderedWindows().filter(win=>{
            if(win.pid!==finder.pid || win.isMinimized)return false;
            const ax=win.axElement(),title=C.attr(ax,"AXTitle") || "";
            return C.attr(ax,"AXSubrole")==="AXStandardWindow" && !/^Searching ["“]/.test(title);
        });
    }
    function drawXRay(canvas,label) {
        const f=canvas.rect,width=Math.min(Math.max(label.length*7+20,80),400),x=(f.w-width)/2;
        canvas.native.replaceElements([
            rectangle("clickZone",0,0,f.w,f.h,"#00000001",0,true),
            {type:"rectangle",action:"stroke",strokeColor:xrayColor+"E6",strokeWidth:3,roundedRectRadii:{xRadius:22,yRadius:22},frame:{x:1.5,y:1.5,w:f.w-3,h:f.h-3}},
            rectangle("tint",3,3,f.w-6,f.h-6,xrayColor+"1F",19),
            rectangle("pill",x,10,width,24,xrayColor+"E0",12),
            text("label",label,x,14,width,20,12,"#FFFFFF","center"),
        ]);
    }
    function move(pos) {
        if(xrayHolds.size)return;
        if(!shown || !current || pop || picker.isOpen() || (hs.application.frontmost()||{}).pid!==current.pid)return;
        if(C.inside(pos,C.frame(current.dialog)) || C.inside(pos,panel && panel.rect)){hideOverlay("pointer over dialog or panel");return;}
        const hit=finderWindows().find(win=>C.inside(pos,win.frame));
        if(!hit){hideOverlay("pointer outside Finder");return;}
        const ax=hit.axElement();
        const path=C.decodePath(C.attr(ax,"AXDocument")) || C.decodePath(C.attr(ax,"AXTitle"));
        if(!path){hideOverlay("Finder path missing");return;}
        // Copy by hand: spreading a native frame yields {}, and the canvas wrapper spreads what it is given.
        const f={x:hit.frame.x,y:hit.frame.y,w:hit.frame.w,h:hit.frame.h};
        if(hovered && hovered.id===hit.id && hovered.path===path && JSON.stringify(hovered.frame)===JSON.stringify(f))return;
        hovered={id:hit.id,path,frame:{x:f.x,y:f.y,w:f.w,h:f.h}};
        if(!overlay) {
            overlay=C.createCanvas(hs,f,hs.canvas.windowLevels.overlay);
            overlay.native.mouseCallback((_,event)=>{
                if(event!=="mouseDown" || pop || picker.isOpen() || !hovered || !current || xrayHolds.size)return;
                const selected=hovered.path,pid=current.pid;
                selectXRay(selected,pid);
            });
        } else overlay.move(f);
        const label=path.split("/").filter(Boolean).slice(-2).join("/") || path;
        drawXRay(overlay,label);
        overlay.show();
    }
    function stopTaps() {
        for(const tap of [clickTap,moveTap])if(tap)runtime.removeTap(tap);
        clickTap=moveTap=null;
        runtime.cancel(moveTimer);moveTimer=null;
    }
    function show() {
        if(!current || !panel)return;
        shown=true;panel.show();startClickTap();
        if(!moveTap)moveTap=runtime.tap([hs.eventtap.eventTypes.mouseMoved],event=>{
            if(xrayHolds.size)return hs.eventtap.emit;
            const pos={...event.location};
            if(!moveTimer)moveTimer=runtime.after(0.016,()=>{moveTimer=null;move(pos);});
            return hs.eventtap.emit;
        },true);
    }
    function hide() {xrayHolds.clear();pendingPress=null;if(overlay)overlay.native.ignoreMouseEvents(false);shown=false;clearTip();dismiss();hideOverlay("UI hidden");stopTaps();if(panel)panel.hide();}
    function destroy() {
        hide();if(panel)panel.destroy();if(overlay)overlay.destroy();panel=overlay=null;current=null;
    }
    return {
        attach(session) {destroy();current=session;const f=C.frame(session.dialog);if(f){buildPanel(f);show();}},
        reposition() {
            if(!panel || !current)return;
            const f=C.frame(current.dialog);if(!f)return;
            const next=panelFrame(f);
            if(JSON.stringify(next)===JSON.stringify(panel.rect))return;
            clearTip();dismiss();panel.move(next);
            panel.native.setElementAttribute(0,"frame",{x:0,y:0,w:PANEL_W,h:f.h});
            const gy=gearY(f.h);
            panel.native.setElementAttribute(5,"frame",{x:10,y:gy,w:ICON,h:ICON});
            panel.native.setElementAttribute(6,"frame",{x:10,y:gy-1,w:ICON,h:ICON});
        },
        // Release only after the native backend has restored the real pointer.
        // Ignore stale synthetic moves rather than replaying their last position.
        holdXRay() {
            const token={};xrayHolds.add(token);
            if(overlay)overlay.native.ignoreMouseEvents(true);
            runtime.cancel(moveTimer);moveTimer=null;
            return () => {
                if(!xrayHolds.delete(token))return;
                if(!xrayHolds.size && overlay)overlay.native.ignoreMouseEvents(false);
                runtime.cancel(moveTimer);moveTimer=null;
            };
        },
        show,hide,destroy,dismiss,showPopover,
        frame:()=>panel && shown ? panel.rect : null,
        status:()=>({panelVisible:shown,popoverVisible:!!pop,pickerVisible:picker.isOpen(),barColor,xrayColor,overlayVisible:!!hovered,xrayHeld:xrayHolds.size>0,overlayHideCount,lastOverlayHideReason,panelFrame:panel && panel.rect}),
    };
};
