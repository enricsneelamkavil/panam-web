/** UI/session-only app lock; never a data-encryption boundary. */
import { create } from "zustand";

export type LockState={
 readonly locked:boolean;
 readonly firstUnlockCompleted:boolean;
 readonly appLockReady:boolean;
 readonly lock:()=>void;
 readonly unlock:()=>void;
 readonly markFirstUnlock:()=>void;
 readonly resetFirstUnlock:()=>void;
 readonly setAppLockReady:(ready:boolean)=>void;
};

export const useLockStore=create<LockState>((set)=>({
 locked:true,
 firstUnlockCompleted:false,
 appLockReady:false,
 lock:()=>set({locked:true}),
 unlock:()=>set((state)=>({locked:false,firstUnlockCompleted:state.firstUnlockCompleted||true})),
 markFirstUnlock:()=>set({firstUnlockCompleted:true}),
 resetFirstUnlock:()=>set({firstUnlockCompleted:false}),
 setAppLockReady:(appLockReady)=>set({appLockReady}),
}));
export { useLockStore as useAppLockStore };
