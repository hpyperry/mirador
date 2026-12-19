const path=require("node:path");module.exports=function resolve(root,rel){const target=path.join(root,rel);return {target,base:path.basename(target)}}
