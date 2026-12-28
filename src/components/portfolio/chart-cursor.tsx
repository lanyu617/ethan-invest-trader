'use client';

import {useRef,useState,type KeyboardEvent,type PointerEvent} from 'react';
import {Icon} from '../ui';
import css from './chart-cursor.module.css';

type Target={day:string;x:number};
type Input=PointerEvent<HTMLDivElement>;

// Search plotted coordinates so sparse dates and dense minute bars both snap
// to the nearest point. An explicit gap is also a target, never an estimate.
function nearest(points:Target[],x:number){
  let lo=0,hi=points.length-1;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(x>(points[mid].x+points[mid+1].x)/2)lo=mid+1;
    else hi=mid;
  }
  return points[lo].day;
}

export function useChartCursor(points:Target[],width:number,onReview?:(day:string)=>void){
  const [picked,pick]=useState<string|null>(null);
  const [preview,show]=useState<string|null>(null);
  const gesture=useRef<{id:number;x:number;y:number;dragging:boolean}|null>(null);
  const last=points.length-1;
  const selected=picked===null?-1:points.findIndex(p=>p.day===picked);
  const current=preview===null?selected:points.findIndex(p=>p.day===preview);
  const index=current<0?last:current;
  function point(event:Input){
    const rect=event.currentTarget.getBoundingClientRect();
    return nearest(points,(event.clientX-rect.left)*width/rect.width);
  }
  function cancel(){
    gesture.current=null;
    show(null);
  }
  function select(position:number){
    cancel();
    pick(points[Math.max(0,Math.min(position,last))].day);
  }
  function reset(){
    cancel();
    pick(null);
  }
  function onPointerDown(event:Input){
    if(!event.isPrimary){cancel();return;}
    if(event.button!==0)return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const dragging=event.pointerType==='mouse';
    gesture.current={id:event.pointerId,x:event.clientX,y:event.clientY,dragging};
    if(dragging)show(point(event));
  }
  function onPointerMove(event:Input){
    const start=gesture.current;
    if(!start){
      if(event.pointerType==='mouse'&&!event.buttons&&selected<0)show(point(event));
      return;
    }
    if(start.id!==event.pointerId)return;
    if(!start.dragging){
      const dx=Math.abs(event.clientX-start.x),dy=Math.abs(event.clientY-start.y);
      if(Math.max(dx,dy)<6)return;
      // A vertical swipe belongs to page scrolling. Keep any earlier selection.
      if(dy>=dx){cancel();return;}
      start.dragging=true;
    }
    show(point(event));
  }
  function onPointerUp(event:Input){
    if(gesture.current?.id!==event.pointerId)return;
    pick(point(event));
    cancel();
  }
  function onKeyDown(event:KeyboardEvent<HTMLDivElement>){
    const step=Math.max(1,Math.round(points.length/10));
    const moves:Record<string,number>={
      ArrowLeft:index-1,ArrowDown:index-1,ArrowRight:index+1,ArrowUp:index+1,
      Home:0,End:last,PageUp:index+step,PageDown:index-step,
    };
    if(event.key==='Escape')reset();
    else if(event.key==='Enter'&&onReview)onReview(points[index].day);
    else if(Object.hasOwn(moves,event.key))select(moves[event.key]);
    else return;
    event.preventDefault();
  }
  return {index,last,active:current>=0,select,reset,bindings:{
    role:'slider',tabIndex:0,'aria-valuemin':1,'aria-valuemax':points.length,'aria-valuenow':index+1,
    'aria-description':'轻触或横滑选点，方向键逐点移动，按 Esc 回到最新。'+(onReview?'按回车查看当日。':''),
    onKeyDown,onPointerDown,onPointerMove,onPointerUp,onPointerCancel:cancel,onLostPointerCapture:cancel,
    onPointerLeave:()=>{if(!gesture.current)show(null);},
    onBlur:cancel,
  }};
}

export function ChartCursorControls({cursor,label,date,onOpen,action='查看明细'}:{
  cursor:ReturnType<typeof useChartCursor>;label:string;date:string;onOpen?:()=>void;action?:string;
}){
  const {index,last,select,reset,active}=cursor;
  return <div role="group" aria-label={label+'定位'} className={css.controls} data-active={active}>
    <button type="button" aria-label="上一个数据点" disabled={index===0} onClick={()=>select(index-1)}><Icon name="chevron" size={16}/></button>
    {onOpen?<button type="button" onClick={onOpen}>{date} · {action}</button>:<span>{date}</span>}
    <button type="button" aria-label="下一个数据点" disabled={index===last} onClick={()=>select(index+1)}><Icon name="chevron" size={16}/></button>
    <button type="button" aria-label="回到最新" disabled={!active} onClick={reset}>最新</button>
  </div>;
}
