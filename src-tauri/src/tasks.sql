-- One row per scheduled run, including failures before any reply was created.
WITH entries AS (
 SELECT m.id,m.chat,m.model,coalesce(r.started,m.created) created,coalesce(i.state,m.state) state,
        m.workflow,m.favorite,coalesce(nullif(r.error,''),m.notice) notice,coalesce(i.elapsed,m.elapsed) elapsed,
        m.input,m.output,coalesce(nullif(r.title,''),nullif(x.title,''),c.title) title,
        x.category,x.tool,c.folder,substr(m.body,1,130) preview,r.job,r.id run,
        coalesce(d.names,'[]') docs,coalesce(u.files,'[]') uploads,coalesce(x.downloads,'[]') downloads,
        CASE WHEN ?1<>'' THEN c.title||coalesce(x.title,'')||coalesce(m.body,'')||coalesce(u.body,'') END searchable
 FROM messages m
 JOIN chats c ON c.id=m.chat
 LEFT JOIN extras x ON x.mid=m.id
 LEFT JOIN runs r ON r.id=(SELECT id FROM runs WHERE mid=m.id ORDER BY id DESC LIMIT 1)
 LEFT JOIN run_info i ON i.run=r.id
 LEFT JOIN run_documents d ON d.run=r.id
 LEFT JOIN messages u ON u.id=m.id-1 AND u.chat=m.chat AND u.user=1
      AND (r.id IS NULL OR EXISTS(SELECT 1 FROM message_scope WHERE mid=u.id AND kind='run'))
 WHERE m.user=0 AND NOT EXISTS(SELECT 1 FROM message_scope WHERE mid=m.id AND kind IN ('delivery','note','revision','file','removed_run'))
   AND NOT EXISTS(SELECT 1 FROM analysis_files WHERE mid=m.id)
 UNION ALL
 SELECT -r.id-1,'','',r.started,coalesce(i.state,'failed'),NULL,0,r.error,i.elapsed,NULL,NULL,
        r.title,'','','',r.error,r.job,r.id,coalesce(d.names,'[]'),'[]','[]',''
 FROM runs r LEFT JOIN run_info i ON i.run=r.id LEFT JOIN run_documents d ON d.run=r.id
 WHERE r.mid IS NULL
), filtered AS (
 SELECT *, docs<>'[]' OR uploads<>'[]' OR downloads<>'[]' hasFiles FROM entries
 WHERE (?2='' OR CASE WHEN state='running' AND chat IN(SELECT value FROM json_each(?5)) THEN 'paused' ELSE state END=?2)
   AND (?1='' OR instr(lower(coalesce(title,'')||coalesce(model,'')||coalesce(notice,'')||coalesce(searchable,'')),lower(?1))
       OR EXISTS(SELECT 1 FROM json_each(docs) WHERE instr(lower(value),lower(?1)))
       OR EXISTS(SELECT 1 FROM json_each(uploads) WHERE instr(lower(json_extract(value,'$.name')),lower(?1)))
       OR EXISTS(SELECT 1 FROM json_each(downloads) WHERE instr(lower(json_extract(value,'$.name')),lower(?1))))
   AND (?6='' OR category=?6) AND (?7='' OR folder=?7)
   AND created>=?8 AND created<?9 AND (?10='' OR model=?10) AND (?11='' OR chat=?11)
)
SELECT id,chat,model,created,state,workflow,favorite,notice,elapsed,input,output,title,category,tool,folder,preview,job,run,hasFiles,
       run=(SELECT id FROM runs WHERE job=filtered.job ORDER BY started DESC,id DESC LIMIT 1) latest,
       CASE WHEN hasFiles THEN (SELECT group_concat(name,' · ') FROM (
         SELECT value name FROM json_each(docs)
         UNION SELECT json_extract(value,'$.name') FROM json_each(uploads)
         UNION SELECT json_extract(value,'$.name') FROM json_each(downloads)
       )) END fileNames
FROM filtered
WHERE ?4='' OR (?4='docs' AND workflow IS NOT NULL) OR (?4='scheduled' AND run IS NOT NULL)
 OR (?4='files' AND hasFiles) OR (?4='favorites' AND favorite=1)
 OR (?4='special' AND (workflow IS NOT NULL OR tool<>'' OR run IS NOT NULL OR hasFiles))
 OR tool=?4
ORDER BY created DESC,id DESC LIMIT 50 OFFSET ?3
