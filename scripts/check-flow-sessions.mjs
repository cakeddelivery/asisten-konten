import {createRequire} from 'node:module';
import {join} from 'node:path';
import {homedir} from 'node:os';

const root=join(process.env.LOCALAPPDATA,'AsKO');
const pilot=join(root,'flow-mcp-pilot');
const requirePilot=createRequire(join(pilot,'package.json'));
const {Client}=requirePilot('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=requirePilot('@modelcontextprotocol/sdk/client/stdio.js');
const profiles=[
  {name:'A',home:join(homedir(),'.flow-mcp'),port:'9333'},
  {name:'B',home:join(root,'flow-session-b'),port:'9334'},
];

for(const profile of profiles){
  const client=new Client({name:'asko-flow-pool-check',version:'1'});
  try{
    await client.connect(new StdioClientTransport({
      command:process.execPath,args:[join(pilot,'dist','index.js')],cwd:pilot,
      env:{FLOW_MCP_HOME:profile.home,FLOW_MCP_CDP_PORT:profile.port},
    }));
    const result=await client.callTool({name:'flow_status',arguments:{}});
    if(result.isError)throw Error('Flow tidak dapat diperiksa');
    const {flow}=JSON.parse(result.content[0].text);
    console.log(JSON.stringify({session:profile.name,signedIn:flow.signedIn,inProject:flow.inProject,credits:flow.credits_remaining??null}));
  }catch{
    console.log(JSON.stringify({session:profile.name,status:'unavailable'}));
    process.exitCode=1;
  }finally{await client.close();}
}
