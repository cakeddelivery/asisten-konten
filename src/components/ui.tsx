'use client';
import Link from 'next/link';
import {ArrowUpRight, Sparkles, X, Check, Play, ChevronRight} from 'lucide-react';
import {useEffect, useRef} from 'react';
export function Logo({light=false}: {light?:boolean}) {return <Link href="/" className={`logo ${light?'logo-light':''}`} aria-label="AsKO beranda"><span className="logo-mark"><Sparkles size={23} strokeWidth={2.4}/></span>AsKO<span className="logo-dot">®</span></Link>}
export function Arrow({size=18}:{size?:number}) {return <ArrowUpRight size={size}/>}
export function Tag({children,dark=false}:{children:React.ReactNode;dark?:boolean}) {return <span className={`tag ${dark?'tag-dark':''}`}>{children}</span>}
export function Modal({title,children,onClose,wide=false}:{title:string;children:React.ReactNode;onClose:()=>void;wide?:boolean}) {
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const dialog=ref.current;dialog?.showModal();const previous=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{dialog?.close();document.body.style.overflow=previous}},[]);
 return <dialog ref={ref} className={`modal ${wide?'modal-wide':''}`} onCancel={onClose} onClick={e=>{if(e.target===ref.current)onClose()}}><div className="modal-head"><h2>{title}</h2><button className="icon-btn" aria-label="Tutup dialog" onClick={onClose}><X size={21}/></button></div>{children}</dialog>
}
export function CheckItem({children}:{children:React.ReactNode}) {return <li className="check-item"><Check size={16}/>{children}</li>}
export function Empty({icon:Icon=Sparkles,title,description,action}:{icon?:typeof Sparkles;title:string;description:string;action?:React.ReactNode}){return <div className="empty"><span className="empty-icon"><Icon size={28}/></span><h3>{title}</h3><p>{description}</p>{action}</div>}
export {Play, ChevronRight};
