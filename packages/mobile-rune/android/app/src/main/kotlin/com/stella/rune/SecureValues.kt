package com.stella.rune

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Secrets kept on this phone only (`__native.secureGet/Set/Remove`, the Android side of iOS's
 * Keychain items): the account session, the device keys of saved logins. Each value is encrypted
 * with AES-256-GCM under a key that lives in the AndroidKeyStore and never leaves it, with the
 * item's name as associated data, so a value can't be moved to another name. The ciphertexts sit
 * in their own preferences file, which backups don't carry (`allowBackup="false"`).
 *
 * Stored form, versioned: `v1:<iv base64>:<ciphertext+tag base64>`.
 */
object SecureValues {
  private const val PREFS = "stella-rune-secure"
  private const val KEY_ALIAS = "stella-rune-secure.v1"
  private const val VERSION = "v1"
  private const val TAG_BITS = 128

  private lateinit var context: Context
  private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }
  /** What was read or written this run, so the JS thread's reads don't each go to the KeyStore. */
  private val cache = ConcurrentHashMap<String, String>()
  private val lock = Any()
  @Volatile private var cachedKey: SecretKey? = null

  fun init(c: Context) {
    context = c.applicationContext
  }

  private fun key(): SecretKey {
    cachedKey?.let { return it }
    return synchronized(lock) {
      cachedKey?.let { return it }
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      val k = (store.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey ?: run {
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
          KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build(),
        )
        gen.generateKey()
      }
      cachedKey = k
      k
    }
  }

  fun get(name: String): String? {
    cache[name]?.let { return it }
    val stored = prefs.getString(name, null) ?: return null
    val parts = stored.split(':')
    if (parts.size != 3 || parts[0] != VERSION) {
      AppLog.write("warn", "secure item in an unknown form; dropped")
      prefs.edit().remove(name).commit()
      return null
    }
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, Base64.decode(parts[1], Base64.NO_WRAP)))
      cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
      val value = String(cipher.doFinal(Base64.decode(parts[2], Base64.NO_WRAP)), Charsets.UTF_8)
      cache[name] = value
      value
    } catch (e: AEADBadTagException) {
      // Written under a key this install no longer has: nothing can read it again.
      AppLog.write("warn", "secure item unreadable (${e.javaClass.simpleName}); dropped")
      prefs.edit().remove(name).commit()
      null
    } catch (e: KeyPermanentlyInvalidatedException) {
      // Written under a key this install no longer has: drop the cached handle and item.
      cachedKey = null
      AppLog.write("warn", "secure key invalidated; dropped")
      prefs.edit().remove(name).commit()
      null
    } catch (e: Throwable) {
      AppLog.write("error", "secure item not read: ${e.javaClass.simpleName}")
      null
    }
  }

  /** The value as stored on disk, decrypted afresh (not from this run's cache); null when absent or unreadable. Changes nothing. */
  fun readStored(name: String): String? {
    val parts = prefs.getString(name, null)?.split(':') ?: return null
    if (parts.size != 3 || parts[0] != VERSION) return null
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, Base64.decode(parts[1], Base64.NO_WRAP)))
      cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
      String(cipher.doFinal(Base64.decode(parts[2], Base64.NO_WRAP)), Charsets.UTF_8)
    } catch (_: Throwable) {
      null
    }
  }

  /** True once the value is on disk, encrypted. */
  fun set(name: String, value: String): Boolean = try {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key())
    cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
    val sealed = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    val stored = "$VERSION:${Base64.encodeToString(cipher.iv, Base64.NO_WRAP)}:${Base64.encodeToString(sealed, Base64.NO_WRAP)}"
    val ok = prefs.edit().putString(name, stored).commit()
    if (ok) cache[name] = value else cache.remove(name)
    ok
  } catch (e: Throwable) {
    AppLog.write("error", "secure item not written: ${e.javaClass.simpleName}")
    cache.remove(name)
    false
  }

  fun remove(name: String) {
    cache.remove(name)
    prefs.edit().remove(name).commit()
  }

  fun has(name: String): Boolean = cache.containsKey(name) || prefs.contains(name)
}
