import { getLanguage } from "./locale-runtime.js";
const labels={
 ja:['画像の保存と投稿','結果画像を保存','Xの投稿画面を開く','結果画像を準備中です。','画像を保存して投稿画面で添付してください。','画像を作れませんでした。本文とURLは共有できます。'],
 en:['Save image and post','Save result image','Open X composer','Preparing the result image.','Save the image and attach it to your post.','Could not create the image. Text and link can still be shared.'],
 de:['Bild speichern und posten','Ergebnisbild speichern','X-Beitrag öffnen','Ergebnisbild wird erstellt.','Bild speichern und anhängen.','Bild nicht verfügbar. Text und Link bleiben teilbar.'],
 es:['Guardar y publicar','Guardar imagen','Abrir publicación en X','Preparando la imagen.','Guarda la imagen y adjúntala al publicar.','No se pudo crear la imagen. Puedes compartir el texto y el enlace.'],
 fr:['Enregistrer et publier','Enregistrer l’image','Ouvrir la publication sur X','Préparation de l’image.','Enregistrez l’image puis joignez-la à la publication.','Image indisponible. Le texte et le lien restent partageables.'],
 id:['Simpan dan kirim','Simpan gambar','Buka kiriman X','Menyiapkan gambar.','Simpan gambar lalu lampirkan ke kiriman.','Gambar gagal dibuat. Teks dan tautan masih dapat dibagikan.'],
 it:['Salva e pubblica','Salva immagine','Apri la pubblicazione su X','Preparazione dell’immagine.','Salva l’immagine e allegala al post.','Immagine non disponibile. Puoi condividere testo e link.'],
 ko:['이미지 저장 및 게시','결과 이미지 저장','X 게시 화면 열기','결과 이미지 준비 중입니다.','이미지를 저장한 뒤 게시물에 첨부하세요.','이미지를 만들지 못했습니다. 텍스트와 링크는 공유할 수 있습니다.'],
 'pt-BR':['Salvar e publicar','Salvar imagem','Abrir publicação no X','Preparando a imagem.','Salve a imagem e anexe-a à publicação.','Não foi possível criar a imagem. Compartilhe o texto e o link.'],
 ru:['Сохранить и опубликовать','Сохранить изображение','Открыть редактор X','Изображение готовится.','Сохраните изображение и прикрепите к записи.','Изображение недоступно. Текст и ссылку можно отправить.'],
 th:['บันทึกและโพสต์','บันทึกภาพผลลัพธ์','เปิดหน้าโพสต์ X','กำลังเตรียมภาพ','บันทึกภาพแล้วแนบในโพสต์','ไม่สามารถสร้างภาพได้ แต่ยังแชร์ข้อความและลิงก์ได้'],
 tr:['Kaydet ve gönder','Sonuç görselini kaydet','X gönderi ekranını aç','Sonuç görseli hazırlanıyor.','Görseli kaydedip gönderiye ekle.','Görsel hazırlanamadı. Metin ve bağlantı paylaşılabilir.'],
 vi:['Lưu và đăng','Lưu ảnh kết quả','Mở trình soạn X','Đang chuẩn bị ảnh.','Lưu ảnh rồi đính kèm vào bài đăng.','Không tạo được ảnh. Vẫn có thể chia sẻ văn bản và liên kết.'],
 'zh-Hans':['保存图片并发帖','保存结果图片','打开 X 发帖页面','正在准备结果图片。','请保存图片，然后在帖子中添加附件。','无法生成图片，仍可分享文字和链接。'],
 'zh-Hant':['儲存圖片並發文','儲存結果圖片','開啟 X 發文頁面','正在準備結果圖片。','請儲存圖片，再將它附加到貼文。','無法產生圖片，仍可分享文字和連結。']
};
const byId = (id) => document.getElementById(id);
let sequence = 0;
let current = null;

// The artwork follows the real result's gold rank, white score, cyan metrics,
// and dark ink palette; no names, ranking responses or unrelated artwork.
export function paintResultImage() {
  const result=byId("screen-result");
  const txt=(sel,root=result)=>root.querySelector(sel)?.textContent.trim()??"";
  const pairs=[...result.querySelectorAll(".result-grid .item")].map(el=>[txt(".k",el),txt(".v",el)]);
  const steps=[...result.querySelectorAll("#result-stage-times li")].map(el=>el.textContent.trim());
  const canvas=document.createElement("canvas"); canvas.width=960;canvas.height=940;
  const ctx=canvas.getContext("2d");
  const grad=ctx.createLinearGradient(0,0,960,940);
  grad.addColorStop(0,"#285b3c");grad.addColorStop(1,"#0f2117");
  ctx.fillStyle=grad;ctx.fillRect(0,0,960,940);
  const round=(x,y,w,h,r,bg,border)=>{
    ctx.beginPath(); ctx.roundRect(x,y,w,h,r);
    ctx.fillStyle=bg; ctx.fill(); ctx.strokeStyle=border; ctx.lineWidth=2;ctx.stroke();
  };
  const write=(text,x,y,size,weight,color,max,align="center")=>{
    ctx.fillStyle=color;ctx.textAlign=align;ctx.textBaseline="middle";
    while (size>14) {ctx.font=weight+" "+size+"px system-ui, sans-serif";if(ctx.measureText(text).width<=max)break;size-=2;}
    ctx.fillText(text,x,y,max);
  };
  write(txt("#home-title",document),480,66,44,850,"#fffdf8",760);
  round(252,106,456,45,23,"#14281c","#6b8d73");
  write(txt(".result-badge"),480,128,24,750,"#fff7d7",414);
  write(txt("#result-mode"),480,179,25,700,"#e1eee3",760);
  round(42,212,876,648,26,"#fffdf8","#ced9cf");
  const score=txt("#result-score"), unit=txt(".result-score .unit");
  ctx.font="900 87px system-ui, sans-serif";
  const scoreWidth=Math.min(630,ctx.measureText(score).width);
  ctx.font="650 30px system-ui, sans-serif";
  const unitWidth=Math.min(120,ctx.measureText(unit).width);
  const scoreLeft=480-(scoreWidth+unitWidth+14)/2;
  write(score,scoreLeft,307,87,900,"#e94b35",630,"left");
  write(unit,scoreLeft+scoreWidth+14,319,30,650,"#51695f",120,"left");
  write(txt(".card > p.muted"),480,240,25,650,"#51695f",790);
  pairs.forEach(([label,value],i)=>{
    const x=68+(i%2)*418,y=382+Math.floor(i/2)*93;
    round(x,y,405,80,15,"#f3f7f2","#e0e8e1");
    write(label,x+202,y+22,24,650,"#51695f",380);
    write(value,x+202,y+53,32,800,"#173327",380);
  });
  write(txt(".stage-breakdown .section-title"),70,682,27,800,"#173327",805,"left");
  steps.forEach((text,i)=>write(text,70,726+i*39,27,630,"#173327",795,"left"));
  return canvas;
}

export function clearResultImage() {
  ++sequence;
  if(current?.href)URL.revokeObjectURL(current.href);
  current=null;
  const panel=byId("result-png-panel");
  if(!panel)return;
  panel.hidden=true; panel.open=false;
  const save=byId("result-png-save");save.hidden=true;save.removeAttribute("href");
  byId("result-png-post").removeAttribute("href");
}

export function prepareResultImage(data, text, url) {
  clearResultImage();
  const panel=byId("result-png-panel");
  if(!panel)return;
  const id=sequence;
  const save=byId("result-png-save"),post=byId("result-png-post"),status=byId("result-png-status");
  const label=labels[getLanguage()]??labels.en;
  const intent=new URL("https://x.com/intent/post");
  intent.searchParams.set("text",text);
  panel.querySelector("summary").textContent=label[0];
  save.textContent=label[1];
  post.textContent=label[2];
  post.href=intent.href;panel.hidden=false;status.textContent=label[3];
  const plain=text.split("\n").filter(line=>line!==url).join("\n");
  current={text:plain,url,href:null,file:null,busy:false};
  const fail=()=>{if(id===sequence)status.textContent=label[5];};
  const build=()=>{
    if(id!==sequence)return;
    try {
      paintResultImage(data).toBlob(blob=>{
        if(id!==sequence)return;
        if(!blob){fail();return;}
        try {
          current.href=URL.createObjectURL(blob);
          save.href=current.href;save.hidden=false;status.textContent=label[4];
          if(typeof File==="function")current.file=new File([blob],"tomatooku-result.png",{type:"image/png"});
        }catch { if(!current.href)fail(); }
      },"image/png");
    }catch{fail();}
  };
  if(document.fonts?.status==="loading") document.fonts.ready.then(build,build);
  else build();
}

export function shareResultImage(fallback) {
  const state=current;
  if(!state)return fallback();
  if(state.busy)return false;
  const panel=byId("result-png-panel");
  const payload={files:[state.file],text:state.text,url:state.url};
  let native=false;
  try {
    native=Boolean(state.file&&typeof navigator.share==="function"&&navigator.canShare?.({files:[state.file]})&&navigator.canShare(payload));
  }catch{}
  if(!native){
    panel.open=true;
    if(state.href)byId("result-png-save").click();
    return fallback();
  }
  state.busy=true;
  const done=error=>{
    if(state!==current)return;
    state.busy=false;
    if(error&&error.name!=="AbortError")panel.open=true;
  };
  try { Promise.resolve(navigator.share(payload)).then(()=>done(),done); } catch(error){done(error);}
  return true;
}
