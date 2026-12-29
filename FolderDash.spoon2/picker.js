"use strict";
const C=require("./core.js");
const W=240,H=383,M=16,SIZE=W-M*2;
const SV={x:M,y:42,w:SIZE,h:SIZE},HUE={x:M,y:264,w:SIZE,h:16};
const RESET={x:116,y:296,w:50,h:26},DONE={x:174,y:296,w:50,h:26};
const DIVIDER={x:M,y:332,w:SIZE,h:1},LINK={x:M,y:343,w:SIZE,h:26};
const TABS={x:M,y:9,w:SIZE,h:26};
const clamp=v=>Math.max(0,Math.min(1,v));
// The canvas stretches a gradient over the shape's diagonal, so on a square the ends of the ramp fall outside it.
// Clamped stops make alpha run from exactly 0 to 1 edge to edge (6/41 and 35/41 are where the edges land).
function alphaRamp(rgb,rising) {
    return Array.from({length:42},(_,i)=>{
        const t=clamp((i-6)/29);
        return rgb+Math.round(255*(rising ? t : 1-t)).toString(16).padStart(2,"0").toUpperCase();
    });
}
function hsvToHex({h,s,v}) {
    const channel=n=>{const k=(n+h*6)%6;return Math.round(255*(v-v*s*Math.max(0,Math.min(k,4-k,1))));};
    return "#"+[5,3,1].map(n=>channel(n).toString(16).padStart(2,"0")).join("").toUpperCase();
}
function hexToHsv(hex) {
    const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255);
    const v=Math.max(r,g,b),d=v-Math.min(r,g,b);
    let h=0;
    if(d)h=v===r ? (g-b)/d : v===g ? 2+(b-r)/d : 4+(r-g)/d;
    return {h:((h/6)+1)%1,s:v ? d/v : 0,v};
}
// A non-activating canvas: a real window would take focus from the app and hide FolderDash.
// Each target is {label,defaultColor,get,onChange,onCommit} and gets a tab. onTarget receives the
// index of the tab being edited, or -1 once the picker has closed. link is {label,onClick}, shown at the bottom.
module.exports=function createPicker(hs,runtime,{level,targets,link,onTarget}) {
    const tabRect=i=>({x:TABS.x+2+i*(TABS.w-4)/targets.length,y:TABS.y+2,w:(TABS.w-4)/targets.length,h:TABS.h-4});
    let active=0;
    let canvas=null,tap=null,timer=null,drag=null,hsv=null,color=null,committed=null,index={};
    function rect(id,f,fill,radius=0) {
        return {id,type:"rectangle",action:"fill",fillColor:fill,frame:{...f},roundedRectRadii:{xRadius:radius,yRadius:radius}};
    }
    function gradient(id,f,colors,angle,radius=0) {
        return {id,type:"rectangle",action:"fill",fillGradient:"linear",fillGradientAngle:angle,fillGradientColors:colors,
            frame:{...f},roundedRectRadii:{xRadius:radius,yRadius:radius}};
    }
    function label(id,value,f,size=13,align="left") {
        return {id,type:"text",text:value,textSize:size,textColor:"#FFFFFF",textAlignment:align,frame:{...f}};
    }
    function thumb(id) {
        return {id,type:"circle",action:"strokeAndFill",strokeColor:"#FFFFFF",strokeWidth:2.5,fillColor:"#000000",center:{x:0,y:0},radius:8};
    }
    function set(id,key,value) {canvas.native.setElementAttribute(index[id],key,value);}
    function draw() {
        const pure=hsvToHex({h:hsv.h,s:1,v:1});
        set("svBase","fillColor",pure);
        set("svThumb","center",{x:SV.x+hsv.s*SV.w,y:SV.y+(1-hsv.v)*SV.h});
        set("svThumb","fillColor",color);
        set("hueThumb","center",{x:HUE.x+hsv.h*HUE.w,y:HUE.y+HUE.h/2});
        set("hueThumb","fillColor",pure);
        set("swatch","fillColor",color);
        set("hex","text",color);
    }
    function flush() {
        runtime.cancel(timer);timer=null;
        if(!canvas)return;
        draw();targets[active].onChange(color);
    }
    function update(next) {
        hsv=next;color=hsvToHex(hsv);
        if(!timer)timer=runtime.after(0.016,flush);
    }
    function dragTo(p) {
        if(drag==="sv")update({h:hsv.h,s:clamp((p.x-SV.x)/SV.w),v:1-clamp((p.y-SV.y)/SV.h)});
        // Stop just short of 1, which is red again and would snap the thumb back to the left.
        else if(drag==="hue")update({...hsv,h:Math.min(clamp((p.x-HUE.x)/HUE.w),0.9999)});
    }
    function commit() {
        if(color===committed)return;
        committed=color;targets[active].onCommit(color);
    }
    function close() {
        if(!canvas)return;
        if(timer)flush();
        commit();
        if(tap)runtime.removeTap(tap);
        canvas.destroy();canvas=tap=drag=null;
        onTarget(-1);
    }
    function load(i) {
        active=i;color=committed=targets[i].get();hsv=hexToHsv(color);
    }
    function select(i) {
        if(i===active)return;
        if(timer)flush();
        commit();load(i);
        set("tab","frame",tabRect(i));draw();onTarget(i);
    }
    function press(p) {
        const hue={x:HUE.x,y:HUE.y-6,w:HUE.w,h:HUE.h+12};
        if(C.inside(p,SV))drag="sv";
        else if(C.inside(p,hue))drag="hue";
        else if(C.inside(p,RESET))drag="reset";
        else if(C.inside(p,DONE))drag="done";
        else if(C.inside(p,LINK))drag="link";
        else if(C.inside(p,TABS))drag="tabs";
        else drag="none";
        dragTo(p);
    }
    function release(p) {
        const kind=drag;drag=null;
        if(kind==="reset" && C.inside(p,RESET)){color=targets[active].defaultColor;hsv=hexToHsv(color);flush();}
        if(kind==="tabs") {
            const i=targets.findIndex((_,n)=>C.inside(p,tabRect(n)));
            if(i>=0)runtime.after(0,()=>{if(canvas)select(i);});
            return;
        }
        if(kind==="done" && C.inside(p,DONE)){runtime.after(0,close);return;}
        if(kind==="link") {
            if(C.inside(p,LINK))runtime.after(0,()=>{close();link.onClick();});
            return;
        }
        if(kind!=="none")runtime.after(0,()=>{if(canvas){flush();commit();}});
    }
    function open(position,ignoreRect) {
        close();load(0);
        canvas=C.createCanvas(hs,{...position,w:W,h:H},level);
        const elements=[
            rect("bg",{x:0,y:0,w:W,h:H},"#2C2C2E",10),
            rect("tabs",TABS,"#1C1C1E",7),rect("tab",tabRect(0),"#636366",5),
            ...targets.map((t,i)=>label("tab_"+i,t.label,{...tabRect(i),y:TABS.y+5,h:18},12,"center")),
            rect("svBase",SV,"#FF0000",4),
            gradient("svWhite",SV,alphaRamp("#FFFFFF",false),0,4),
            gradient("svBlack",SV,alphaRamp("#000000",true),90,4),
            gradient("hue",HUE,["#FF0000","#FFFF00","#00FF00","#00FFFF","#0000FF","#FF00FF","#FF0000"],0,8),
            thumb("svThumb"),thumb("hueThumb"),
            rect("swatch",{x:M,y:297,w:24,h:24},color,5),
            label("hex",color,{x:M+30,y:301,w:68,h:18},12),
            rect("reset",RESET,"#48484A",6),label("resetLabel","Reset",{...RESET,y:RESET.y+5,h:18},12,"center"),
            rect("done",DONE,"#0A84FF",6),label("doneLabel","Done",{...DONE,y:DONE.y+5,h:18},12,"center"),
            rect("divider",DIVIDER,"#48484A"),
            rect("link",LINK,"#48484A",6),label("linkLabel",link.label,{...LINK,y:LINK.y+5,h:18},12,"center"),
        ];
        index=Object.fromEntries(elements.map((el,i)=>[el.id,i]));
        canvas.native.appendElements(elements);
        draw();canvas.show();onTarget(0);
        const types=hs.eventtap.eventTypes;
        tap=runtime.tap([types.leftMouseDown,types.leftMouseDragged,types.leftMouseUp,types.keyDown],event=>{
            if(!canvas)return hs.eventtap.emit;
            if(event.code===types.keyDown) {
                if(event.keyCode!==53)return hs.eventtap.emit;
                // Escape closes the picker, not the file dialog behind it.
                runtime.after(0,close);return hs.eventtap.consume;
            }
            const p={x:event.location.x-canvas.rect.x,y:event.location.y-canvas.rect.y};
            if(event.code===types.leftMouseDown) {
                if(C.inside(event.location,canvas.rect)){press(p);return hs.eventtap.consume;}
                if(!C.inside(event.location,ignoreRect))runtime.after(0,close);
                return hs.eventtap.emit;
            }
            if(!drag)return hs.eventtap.emit;
            if(event.code===types.leftMouseDragged)dragTo(p);
            else release(p);
            return hs.eventtap.consume;
        },false);
    }
    return {open,close,isOpen:()=>!!canvas,width:W,height:H};
};
module.exports.hsvToHex=hsvToHex;
module.exports.hexToHsv=hexToHsv;
