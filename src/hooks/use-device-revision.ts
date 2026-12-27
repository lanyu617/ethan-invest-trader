import {useEffect,useState} from 'react';

// Update only local views after a manual restore. Reloading the workspace
// would discard unsaved journal text.
export function useDeviceRevision(){
  const [revision,update]=useState(0);
  useEffect(()=>{
    const restore=()=>update(n=>n+1);
    window.addEventListener('device-restored',restore);
    return ()=>window.removeEventListener('device-restored',restore);
  },[]);
  return revision;
}
