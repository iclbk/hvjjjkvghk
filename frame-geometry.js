(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.NoBoundzFrameGeometry=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
  const rect=(x,y,width,height)=>({x,y,width,height});

  function fitContain(sourceWidth,sourceHeight,previewWidth,previewHeight){
    const scale=Math.min(previewWidth/sourceWidth,previewHeight/sourceHeight);
    return {scale,x:(previewWidth-sourceWidth*scale)/2,y:(previewHeight-sourceHeight*scale)/2,
      width:sourceWidth*scale,height:sourceHeight*scale};
  }

  // Console gameplay is 16:9. Remote Play may wrap that image in a wider or
  // taller capture surface, so use its centred gameplay rectangle. Capture
  // cards intentionally keep the complete native frame as the reference path.
  function contentRect(sourceWidth,sourceHeight,isRemote){
    if(!isRemote)return rect(0,0,sourceWidth,sourceHeight);
    const target=16/9,aspect=sourceWidth/sourceHeight;
    if(Math.abs(aspect-target)<.002)return rect(0,0,sourceWidth,sourceHeight);
    if(aspect>target){const width=sourceHeight*target;return rect((sourceWidth-width)/2,0,width,sourceHeight)}
    const height=sourceWidth/target;return rect(0,(sourceHeight-height)/2,sourceWidth,height);
  }

  function create(sourceWidth,sourceHeight,previewWidth,previewHeight,roiPreview,isRemote){
    if(!(sourceWidth>0&&sourceHeight>0&&previewWidth>0&&previewHeight>0))throw new Error('Invalid frame dimensions');
    const display=fitContain(sourceWidth,sourceHeight,previewWidth,previewHeight);
    const content=contentRect(sourceWidth,sourceHeight,isRemote);
    const contentPreview=rect(display.x+content.x*display.scale,display.y+content.y*display.scale,
      content.width*display.scale,content.height*display.scale);
    const left=clamp(roiPreview.x,contentPreview.x,contentPreview.x+contentPreview.width);
    const top=clamp(roiPreview.y,contentPreview.y,contentPreview.y+contentPreview.height);
    const right=clamp(roiPreview.x+roiPreview.width,contentPreview.x,contentPreview.x+contentPreview.width);
    const bottom=clamp(roiPreview.y+roiPreview.height,contentPreview.y,contentPreview.y+contentPreview.height);
    const clippedPreview=rect(left,top,Math.max(2,right-left),Math.max(2,bottom-top));
    const sourceRoi=rect((clippedPreview.x-display.x)/display.scale,(clippedPreview.y-display.y)/display.scale,
      clippedPreview.width/display.scale,clippedPreview.height/display.scale);
    return {sourceWidth,sourceHeight,previewWidth,previewHeight,isRemote,display,content,contentPreview,
      roiPreview:clippedPreview,sourceRoi,
      detectorBoxToSource(box,detectorWidth,detectorHeight){return rect(
        sourceRoi.x+box.left/detectorWidth*sourceRoi.width,
        sourceRoi.y+box.top/detectorHeight*sourceRoi.height,
        box.width/detectorWidth*sourceRoi.width,
        box.height/detectorHeight*sourceRoi.height)},
      sourceBoxToPreview(box){return rect(display.x+box.x*display.scale,display.y+box.y*display.scale,
        box.width*display.scale,box.height*display.scale)}
    };
  }
  return {fitContain,contentRect,create};
});
