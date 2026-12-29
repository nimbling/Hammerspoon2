"use strict";

function wildcard(pattern) {
    return new RegExp("^" + pattern.split("*").map(part => part.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join(".*") + "$");
}
module.exports = function createStorage(hs, options, report) {
    function read(file) {
        const contents = hs.fs.exists(file) ? hs.fs.read(file) : "";
        if (contents === null) throw new Error("Cannot read " + file);
        const comments=[],paths=[];
        for (const line of (contents || "").split(/\r?\n/)) {
            if (line.startsWith("#")) comments.push(line);
            else if (/\S/.test(line)) paths.push(line);
        }
        return {comments,paths};
    }
    function write(file, header, paths) {
        const comments = read(file).comments;
        const text = (comments.length ? comments : [header]).concat(paths).join("\n")+"\n";
        if (!hs.fs.write(file,text,false)) {report(new Error("Cannot write " + file));return false;}
        return true;
    }
    // One "name #RRGGBB" per line.
    function readColors() {
        const file=options.colorsFile,colors={};
        for(const line of ((hs.fs.exists(file) && hs.fs.read(file)) || "").split(/\r?\n/)) {
            const match=/^\s*(\w+)\s+(#[0-9a-f]{6})\s*$/i.exec(line);
            if(match)colors[match[1]]=match[2].toUpperCase();
        }
        return colors;
    }
    return {
        favoritesFile:options.favoritesFile, recentsFile:options.recentsFile, excludedAppsFile:options.excludedAppsFile,
        loadFavorites:() => read(options.favoritesFile).paths,
        loadRecents:() => read(options.recentsFile).paths,
        saveFavorites:paths => write(options.favoritesFile,"# FolderDash favorites",paths),
        addRecent(path) {
            if(!path)return;
            const paths=read(options.recentsFile).paths.filter(p=>p!==path);
            paths.unshift(path);
            write(options.recentsFile,"# FolderDash recents",paths.slice(0,options.maxRecents));
        },
        loadColor(name) {return readColors()[name] || null;},
        saveColor(name,color) {
            const colors={...readColors(),[name]:color};
            const text=Object.entries(colors).map(([key,value])=>key+" "+value+"\n").join("");
            if(!hs.fs.write(options.colorsFile,text,false))report(new Error("Cannot write "+options.colorsFile));
        },
        isAppExcluded(name) {return !!name && read(options.excludedAppsFile).paths.some(pattern => wildcard(pattern).test(name));},
    };
};
module.exports.wildcard = wildcard;
