const { contextBridge, ipcRenderer } = require("electron");

const preloadInjectObj = {
  openPage: (url) => ipcRenderer.invoke("openPage", url),
  startDownloadAlbum: () => ipcRenderer.invoke("startDownloadAlbum"),
  getAlbumList: (qqGroup) => ipcRenderer.invoke("getAlbumList", qqGroup),
  createDownloadAlbum: (qunId, arr, useZip) =>
    ipcRenderer.invoke("createDownloadAlbum", qunId, arr, useZip),
  stopDownloadAlbum: (id) => ipcRenderer.invoke("stopDownloadAlbum", id),
  resumeDownloadAlbum: (id) => ipcRenderer.invoke("resumeDownloadAlbum", id),
  deleteDownloadAlbum: (id) => ipcRenderer.invoke("deleteDownloadAlbum", id),
  getDownloadAlbumStatus: () => ipcRenderer.invoke("getDownloadAlbumStatus"),
};

contextBridge.exposeInMainWorld("QQ", preloadInjectObj);
exports.preloadInjectObj=preloadInjectObj
