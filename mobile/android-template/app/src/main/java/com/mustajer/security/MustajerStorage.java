package com.mustajer.security;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "MustajerStorage")
public class MustajerStorage extends Plugin {
  private static final int MAX_BACKUP_BYTES = 50 * 1024 * 1024;
  @PluginMethod public void saveBackup(PluginCall call) {
    String filename=call.getString("filename","mustajer-backup.json");
    String content=call.getString("content");
    if(content==null){call.reject("محتوى النسخة الاحتياطية غير موجود");return;}
    Intent i=new Intent(Intent.ACTION_CREATE_DOCUMENT); i.addCategory(Intent.CATEGORY_OPENABLE);
    i.setType("application/json"); i.putExtra(Intent.EXTRA_TITLE,filename);
    startActivityForResult(call,i,"saveBackupResult");
  }
  @ActivityCallback private void saveBackupResult(PluginCall call, ActivityResult result) {
    if(call==null)return;
    if(result.getResultCode()!=Activity.RESULT_OK||result.getData()==null||result.getData().getData()==null){call.reject("تم إلغاء اختيار مكان حفظ النسخة");return;}
    Uri uri=result.getData().getData();
    try(OutputStream out=getContext().getContentResolver().openOutputStream(uri,"w")){
      if(out==null)throw new IllegalStateException("تعذر فتح ملف الوجهة");
      byte[] bytes=call.getString("content").getBytes(StandardCharsets.UTF_8);
      if(bytes.length>MAX_BACKUP_BYTES)throw new IllegalArgumentException("حجم النسخة أكبر من 50 ميغابايت");
      out.write(bytes);out.flush();JSObject ret=new JSObject();ret.put("saved",true);ret.put("uri",uri.toString());call.resolve(ret);
    }catch(Exception e){call.reject("تعذر حفظ النسخة الاحتياطية: "+e.getMessage(),e);}
  }
  @PluginMethod public void pickBackup(PluginCall call) {
    Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT);i.addCategory(Intent.CATEGORY_OPENABLE);i.setType("*/*");
    i.putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"application/json","text/json"});
    startActivityForResult(call,i,"pickBackupResult");
  }
  @ActivityCallback private void pickBackupResult(PluginCall call, ActivityResult result) {
    if(call==null)return;
    if(result.getResultCode()!=Activity.RESULT_OK||result.getData()==null||result.getData().getData()==null){call.reject("تم إلغاء اختيار ملف النسخة الاحتياطية");return;}
    Uri uri=result.getData().getData();
    try(InputStream in=getContext().getContentResolver().openInputStream(uri);ByteArrayOutputStream out=new ByteArrayOutputStream()){
      if(in==null)throw new IllegalStateException("تعذر فتح الملف");
      byte[] buf=new byte[8192];int n;while((n=in.read(buf))!=-1){if(out.size()+n>MAX_BACKUP_BYTES)throw new IllegalArgumentException("ملف النسخة أكبر من 50 ميغابايت");out.write(buf,0,n);}
      JSObject ret=new JSObject();ret.put("data",out.toString("UTF-8"));ret.put("uri",uri.toString());call.resolve(ret);
    }catch(Exception e){call.reject("تعذر قراءة النسخة الاحتياطية: "+e.getMessage(),e);}
  }
}
