package expo.modules.diaryscreenlock

import android.annotation.TargetApi
import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.KeyStore
import java.util.UUID
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey

class DiaryScreenLockModule : Module() {
  private data class Grant(val recoveryId: String, val token: String, val expiresAt: Long)
  private var grant: Grant? = null
  private var pending: CancellationSignal? = null
  private val authSeconds = 120

  override fun definition() = ModuleDefinition {
    Name("DiaryScreenLock")

    Function("isAvailable") { isAvailable() }

    AsyncFunction("enroll") { promise: Promise ->
      if (!isAvailable()) {
        promise.reject("SCREEN_LOCK_UNAVAILABLE", "请先在手机系统中设置安全锁屏", null)
        return@AsyncFunction
      }
      if (pending != null) {
        promise.reject("SCREEN_LOCK_BUSY", "锁屏验证正在进行", null)
        return@AsyncFunction
      }
      val id = newId()
      try {
        createKey(id)
        authenticate(promise, "开启日记口令找回", { deleteKey(id) }) {
          useKey(id)
          id
        }
      } catch (_: Exception) {
        deleteKey(id)
        promise.reject("SCREEN_LOCK_ENROLL_FAILED", "无法开通锁屏找回，请重试", null)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("authorize") { id: String, promise: Promise ->
      grant = null
      if (!isAvailable() || !hasKey(id)) {
        promise.reject("SCREEN_LOCK_UNAVAILABLE", "锁屏找回不可用，请使用原口令或备份恢复", null)
        return@AsyncFunction
      }
      authenticate(promise, "重设日记口令") {
        useKey(id)
        val token = newId()
        grant = Grant(id, token, SystemClock.elapsedRealtime() + authSeconds * 1000L)
        token
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("consume") { id: String, token: String ->
      val current = grant
      grant = null
      current != null && current.recoveryId == id && current.token == token &&
        SystemClock.elapsedRealtime() < current.expiresAt && isAvailable() &&
        runCatching { useKey(id) }.isSuccess
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("forget") { id: String ->
      if (grant?.recoveryId == id) grant = null
      deleteKey(id)
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersBackground { grant = null }
    OnDestroy {
      grant = null
      pending?.cancel()
    }
  }

  private fun isAvailable(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    val context = appContext.reactContext ?: return false
    return context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true &&
      context.getSystemService(BiometricManager::class.java)
        ?.canAuthenticate(BiometricManager.Authenticators.DEVICE_CREDENTIAL) == BiometricManager.BIOMETRIC_SUCCESS
  }

  private fun newId() = UUID.randomUUID().toString().replace("-", "")

  private fun alias(id: String): String {
    require(id.length == 32 && id.all { it in '0'..'9' || it in 'a'..'f' })
    return "diary-screen-lock-$id"
  }

  private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun hasKey(id: String) = runCatching { keyStore().containsAlias(alias(id)) }.getOrDefault(false)

  private fun deleteKey(id: String) {
    runCatching { keyStore().deleteEntry(alias(id)) }
  }

  @TargetApi(Build.VERSION_CODES.R)
  private fun createKey(id: String) {
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(alias(id), KeyProperties.PURPOSE_SIGN)
        .setUserAuthenticationRequired(true)
        .setUserAuthenticationParameters(authSeconds, KeyProperties.AUTH_DEVICE_CREDENTIAL)
        .build()
    )
    generator.generateKey()
  }

  private fun useKey(id: String) {
    val key = keyStore().getKey(alias(id), null) as SecretKey
    // Android invalidates this key if the secure screen lock is removed or forcibly reset.
    Mac.getInstance("HmacSHA256").apply { init(key) }.doFinal(byteArrayOf(0))
  }

  @TargetApi(Build.VERSION_CODES.R)
  private fun authenticate(promise: Promise, title: String, onAbort: () -> Unit = {}, onSuccess: () -> String) {
    val activity = appContext.currentActivity
    if (activity == null || pending != null) {
      onAbort()
      promise.reject("SCREEN_LOCK_BUSY", "暂时无法打开锁屏验证，请重试", null)
      return
    }
    val signal = CancellationSignal()
    pending = signal
    try {
      BiometricPrompt.Builder(activity)
        .setTitle(title)
        .setAllowedAuthenticators(BiometricManager.Authenticators.DEVICE_CREDENTIAL)
        .build()
        .authenticate(signal, activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            pending = null
            try {
              promise.resolve(onSuccess())
            } catch (_: Exception) {
              onAbort()
              promise.reject("SCREEN_LOCK_KEY_UNAVAILABLE", "锁屏找回绑定不可用，请使用原口令或备份恢复", null)
            }
          }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            pending = null
            onAbort()
            if (errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED ||
              errorCode == BiometricPrompt.BIOMETRIC_ERROR_CANCELED) {
              promise.resolve(null)
            } else {
              promise.reject("SCREEN_LOCK_FAILED", "锁屏验证未完成，请重试", null)
            }
          }
        })
    } catch (_: Exception) {
      pending = null
      onAbort()
      promise.reject("SCREEN_LOCK_FAILED", "无法打开锁屏验证，请重试", null)
    }
  }
}
