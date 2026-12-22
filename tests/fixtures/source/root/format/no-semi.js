function greet(name,options){const prefix=options&&options.upper?'HELLO':'hello'
if(!name){return prefix+' world'}
const items=[1,2,3].map((item)=>item*2)
return prefix+' '+name+' '+items.join(',')}
