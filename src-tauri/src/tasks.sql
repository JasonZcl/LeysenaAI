-- Only task center visibility changes; chat and artifact queries stay independent.
WITH entries AS (
 SELECT e.id,coalesce(m.chat,'') chat,coalesce(m.model,'') model,e.created,e.state,
        m.workflow,coalesce(m.favorite,0) favorite,coalesce(nullif(r.error,''),m.notice) notice,e.elapsed,
        m.input,m.output,coalesce(nullif(r.title,''),nullif(x.title,''),c.title,r.title) title,
        x.category,x.tool,c.folder,CASE WHEN e.mid IS NULL THEN r.error ELSE substr(m.body,1,130) END preview,
        r.job,e.run,e.pinned,
        -- Skip empty collections. Validate each source independently so a damaged
        -- attachment list cannot hide usable names from another source.
        CASE WHEN d.names<>'[]' OR u.files<>'[]' OR x.downloads<>'[]' THEN (
          SELECT group_concat(name,' · ') FROM (
            SELECT DISTINCT CASE
              WHEN src.is_doc=1 AND item.type='text' THEN item.value
              WHEN src.is_doc=0 AND item.type='object' THEN
                CASE WHEN json_type(item.value,'$.name')='text'
                     THEN json_extract(item.value,'$.name') END
            END AS name
            FROM (
              SELECT d.names AS raw,1 AS is_doc
              UNION ALL SELECT u.files,0
              UNION ALL SELECT x.downloads,0
            ) AS src
            CROSS JOIN json_each(
              CASE WHEN json_valid(src.raw) THEN
                CASE WHEN json_type(src.raw)='array' THEN src.raw END
              END
            ) AS item
            ORDER BY name
          ) WHERE trim(name,char(
            -- Match the whitespace set used by chat filenames and JavaScript trim().
            9,10,11,12,13,32,0xA0,0x1680,
            0x2000,0x2001,0x2002,0x2003,0x2004,0x2005,
            0x2006,0x2007,0x2008,0x2009,0x200A,
            0x2028,0x2029,0x202F,0x205F,0x3000,0xFEFF
          ))<>''
        ) END AS fileNames,
        CASE WHEN ?1<>'' THEN coalesce(c.title,'')||coalesce(x.title,'')||coalesce(m.body,'')||coalesce(u.body,'') END searchable
 FROM task_center_entries e
 LEFT JOIN messages m ON m.id=e.mid
 LEFT JOIN chats c ON c.id=m.chat
 LEFT JOIN extras x ON x.mid=e.mid
 LEFT JOIN runs r ON r.id=e.run
 LEFT JOIN run_documents d ON d.run=e.run
 LEFT JOIN messages u ON u.id=m.id-1 AND u.chat=m.chat AND u.user=1
      AND (e.run IS NULL OR EXISTS(SELECT 1 FROM message_scope WHERE mid=u.id AND kind='run'))
), filtered AS (
 SELECT *,fileNames IS NOT NULL AS hasFiles FROM entries
 WHERE (?2='' OR CASE WHEN state='running' AND chat IN(SELECT value FROM json_each(?5)) THEN 'paused' ELSE state END=?2)
   AND (?1='' OR instr(lower(coalesce(title,'')||coalesce(model,'')||coalesce(notice,'')||coalesce(searchable,'')),lower(?1))
       OR instr(lower(fileNames),lower(?1)))
   AND (?6='' OR category=?6) AND (?7='' OR folder=?7)
   AND created>=?8 AND created<?9 AND (?10='' OR model=?10) AND (?11='' OR chat=?11)
)
SELECT id,chat,model,created,state,workflow,favorite,notice,elapsed,input,output,title,category,tool,folder,preview,job,run,hasFiles,pinned,
       run=(SELECT id FROM runs WHERE job=filtered.job ORDER BY started DESC,id DESC LIMIT 1) latest,
       fileNames
FROM filtered
WHERE ?4='' OR (?4='docs' AND workflow IS NOT NULL) OR (?4='scheduled' AND run IS NOT NULL)
 OR (?4='files' AND hasFiles) OR (?4='favorites' AND favorite=1)
 OR (?4='special' AND (workflow IS NOT NULL OR tool<>'' OR run IS NOT NULL OR hasFiles))
 OR tool=?4
ORDER BY pinned DESC,created DESC,id DESC LIMIT 50 OFFSET ?3
